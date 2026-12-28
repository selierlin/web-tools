// form-persist restores both editors and the mode before we attach input handlers.
document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const panes = ['left', 'right'].map((side, index) => {
        const panel = $(side + 'Panel');
        const numbers = $(side + 'LineNumbers');
        return {
            panel, input: $(side + 'Text'), label: index ? 'B' : 'A',
            numbers: numbers.appendChild(document.createElement('span')),
            mirror: panel.querySelector('.mirror'), bars: panel.querySelector('.bars'),
            arrows: $(side + 'Arrows').appendChild(document.createElement('div')),
            changes: new Map(), starts: new Map(), top: 0, loadSeq: 0
        };
    });
    const [left, right] = panes;
    const style = getComputedStyle(left.input);
    const lineHeight = parseFloat(style.lineHeight), padding = parseFloat(style.paddingTop);
    const tools = $('diffTools'), progress = $('progressText'), search = $('searchInput');
    let blocks = [], sites = [], current = 0, reason = '', undo, timer, noticeTimer, searchTimer, query;
    let json, message;

    function status(text, error = false) {
        clearTimeout(noticeTimer);
        progress.classList.toggle('error', error);
        message = progress.textContent = text;
    }

    function notify(text) {
        progress.textContent = text;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => progress.textContent = message, 1600);
    }

    function legacyCopy(text) {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (!ok) throw new Error('copy failed');
    }

    function escape(text) {
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // Search across token boundaries, including a hit that starts outside an underline.
    function paint(text, parts) {
        const hits = query && text.matchAll(query);
        let hit = hits && hits.next().value;
        if (!hit && !parts) return '';
        let offset = 0, html = '';
        for (const part of parts || [{ text }]) {
            if (part.changed) html += '<u>';
            const end = offset + part.text.length;
            while (offset < end) {
                const start = hit?.index ?? Infinity;
                const marked = offset >= start;
                const next = Math.min(end, marked ? start + hit[0].length : start);
                const piece = escape(text.slice(offset, next));
                html += marked ? `<mark>${piece}</mark>` : piece;
                offset = next;
                if (marked && offset === start + hit[0].length) hit = hits.next().value;
            }
            if (part.changed) html += '</u>';
        }
        return html;
    }

    // Keep only the visible lines plus a small buffer in the non-editable layers.
    function render(pane, force = false) {
        const { input, numbers, bars, mirror, arrows, lines } = pane;
        const top = input.scrollTop;
        const first = Math.max(0, Math.floor(top / lineHeight) - 3);
        const last = Math.min(lines.length, Math.ceil((top + input.clientHeight) / lineHeight) + 3);
        const y = first * lineHeight - top;
        numbers.style.transform = bars.style.transform = arrows.style.transform = `translateY(${padding + y}px)`;
        mirror.style.transform = `translate(${-input.scrollLeft}px, ${y}px)`;
        if (!force && first === pane.first && last === pane.last) return;
        pane.first = first;
        pane.last = last;
        const labels = [], content = [];
        let stripes = '', buttons = '';
        for (let i = first; i <= last; i++) {
            const pos = (i - first) * lineHeight;
            const block = pane.starts.get(i);
            if (block !== undefined) {
                const toRight = pane === left;
                const title = reason || (toRight ? 'A 回传到 B' : 'B 回传到 A');
                buttons += `<button style="top:${pos}px" data-block="${block}" data-to="${toRight ? 'right' : 'left'}" title="${title}" aria-label="${title}" ${reason ? 'disabled' : ''}>${toRight ? '→' : '←'}</button>`;
            }
            if (i === last) break;
            const change = pane.changes.get(i);
            const invalid = i === pane.invalidLine;
            if (change || invalid) {
                const cls = invalid ? 'invalid' : change.site === current ? 'current' : '';
                stripes += `<i class="${cls}" style="top:${pos}px;height:${lineHeight}px"></i>`;
            }
            labels.push(change || invalid ? `<b>${i + 1}</b>` : i + 1);
            content.push(paint(lines[i], change?.parts));
        }
        numbers.innerHTML = labels.join('\n');
        mirror.innerHTML = content.join('\n');
        bars.innerHTML = stripes;
        arrows.innerHTML = buttons;
    }

    function scrollToLine(pane, top) {
        pane.input.scrollTop = top;
        // Read back the clamped value so the resulting scroll event cannot pull the other side back.
        pane.top = pane.input.scrollTop;
        render(pane);
    }

    function navigate(index, jump = false) {
        const count = sites.length;
        current = Math.max(0, Math.min(index, count - 1));
        $('prevChange').disabled = !current;
        $('nextChange').disabled = current + 1 >= count;
        $('undoBtn').disabled = !undo;
        $('diffPosition').textContent = `第 ${count ? current + 1 : 0} / 共 ${count} 处`;
        const list = $('changeLines');
        const hadFocus = list.contains(document.activeElement);
        list.parentElement.hidden = !count;
        const start = Math.max(0, current - 30);
        list.innerHTML = sites.slice(start, start + 80).map(({ a, b }, n) => {
            const id = start + n;
            const label = a == null ? `B${b + 1}` : b == null ? `A${a + 1}` : a === b ? a + 1 : `${a + 1}/${b + 1}`;
            return `<button data-index="${id}" ${id === current ? 'aria-current="true"' : ''}>${label}</button>`;
        }).join('');
        if (count) {
            const active = list.querySelector('[aria-current]');
            list.scrollLeft += active.getBoundingClientRect().left - list.getBoundingClientRect().left - list.clientWidth / 2;
            if (hadFocus) active.focus({ preventScroll: true });
        }
        for (const btn of tools.querySelectorAll('[data-to]')) {
            btn.disabled = !count || !!reason;
            btn.title = reason || '回传当前差异';
        }
        for (const pane of panes) {
            if (jump && count) {
                const site = sites[current];
                const line = pane === left ? site.a ?? site.aPos : site.b ?? site.bPos;
                scrollToLine(pane, (line - 3) * lineHeight);
            }
            render(pane, true);
        }
    }

    function replace(pane, value) {
        const { input } = pane;
        pane.loadSeq++;
        if (input.value === value) return;
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Lossless JSON tree: keeps raw number/string tokens so formatting and key sorting never change values.
    function parseJsonTree(raw, onNode) {
        let i = 0;
        const ws = () => { while (i < raw.length && ' \t\n\r'.includes(raw[i])) i++; };
        function string() {
            const start = i++;
            while (i < raw.length) {
                const c = raw[i++];
                if (c === '\\') i++;
                else if (c === '"') {
                    const token = raw.slice(start, i);
                    return { raw: token, key: JSON.parse(token) };
                }
            }
            throw new SyntaxError('unterminated string');
        }
        function value() {
            onNode?.();
            ws();
            const c = raw[i];
            if (c === '"') return { raw: string().raw };
            if (c === '{') {
                i++;
                const entries = [];
                ws();
                if (raw[i] === '}') { i++; return { entries }; }
                for (;;) {
                    ws();
                    const key = string();
                    ws();
                    i++;
                    entries.push({ key: key.key, raw: key.raw, value: value() });
                    ws();
                    if (raw[i++] === '}') return { entries };
                }
            }
            if (c === '[') {
                i++;
                const items = [];
                ws();
                if (raw[i] === ']') { i++; return { items }; }
                for (;;) {
                    items.push(value());
                    ws();
                    if (raw[i++] === ']') return { items };
                }
            }
            for (const literal of ['true', 'false', 'null']) {
                if (raw.startsWith(literal, i)) { i += literal.length; return { raw: literal }; }
            }
            const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
            number.lastIndex = i;
            const match = number.exec(raw);
            if (!match) throw new SyntaxError('invalid token');
            i = number.lastIndex;
            return { raw: match[0] };
        }
        const root = value();
        ws();
        if (i !== raw.length) throw new SyntaxError('trailing data');
        return root;
    }

    function sortJsonKeys(node) {
        if (node.entries) {
            node.entries.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
            for (const entry of node.entries) sortJsonKeys(entry.value);
        } else if (node.items) {
            for (const item of node.items) sortJsonKeys(item);
        }
    }

    function stringifyJsonTree(node, indent, depth = 0) {
        if (node.entries) {
            if (!node.entries.length) return '{}';
            const pad = indent ? '\n' + ' '.repeat(indent * (depth + 1)) : '';
            const end = indent ? '\n' + ' '.repeat(indent * depth) : '';
            const sep = indent ? ',\n' + ' '.repeat(indent * (depth + 1)) : ',';
            return '{' + pad + node.entries.map(entry => entry.raw + (indent ? ': ' : ':') + stringifyJsonTree(entry.value, indent, depth + 1)).join(sep) + end + '}';
        }
        if (node.items) {
            if (!node.items.length) return '[]';
            const pad = indent ? '\n' + ' '.repeat(indent * (depth + 1)) : '';
            const end = indent ? '\n' + ' '.repeat(indent * depth) : '';
            const sep = indent ? ',\n' + ' '.repeat(indent * (depth + 1)) : ',';
            return '[' + pad + node.items.map(item => stringifyJsonTree(item, indent, depth + 1)).join(sep) + end + ']';
        }
        return node.raw;
    }

    function arrange(pane, force = false) {
        const raw = pane.input.value;
        const sort = $('optJsonSort').checked, pretty = force || $('optJsonFormat').checked;
        if (!json || !raw.trim() || (!pretty && !sort) || raw.length > 2000000) return;
        try {
            JSON.parse(raw);
            let nodes = 0;
            const tree = parseJsonTree(raw, () => {
                if (pretty && ++nodes > 20001) throw new RangeError();
            });
            if (sort) sortJsonKeys(tree);
            const text = stringifyJsonTree(tree, pretty || raw.includes('\n') ? 2 : 0);
            if (text.length > 2000000) throw new RangeError();
            replace(pane, text);
        } catch (error) {
            // Invalid input is left intact; compare reports the side and syntax location.
            if (error instanceof RangeError) pane.formatError = `${pane.label} 侧 JSON 嵌套过深或格式化后超过 2 万项 / 200 万字符。`;
        }
    }

    function validate(pane) {
        const raw = pane.input.value;
        if (!json || !raw.trim()) return '';
        if (pane.formatError) return pane.formatError;
        try {
            JSON.parse(raw);
            return '';
        } catch (error) {
            // Some engines supply only a token excerpt. Don't guess a line for an ambiguous token.
            const line = /line (\d+) column/.exec(error.message);
            const token = /^Unexpected token '(.)'/.exec(error.message)?.[1];
            if (line) pane.invalidLine = Number(line[1]) - 1;
            else if (!raw.includes('\n')) pane.invalidLine = 0;
            else if (/Unexpected end/.test(error.message)) pane.invalidLine = pane.lines.length - 1;
            else if (token && raw.indexOf(token) === raw.lastIndexOf(token)) {
                pane.invalidLine = raw.slice(0, raw.indexOf(token)).split('\n').length - 1;
            }
            const where = pane.invalidLine < 0 ? '' : `（第 ${pane.invalidLine + 1} 行）`;
            return `${pane.label} 侧 JSON 格式不正确${where}，请检查引号、逗号和括号。`;
        }
    }

    function compare(index = 0) {
        clearTimeout(timer);
        timer = null;
        tools.inert = document.querySelector('.gap').inert = false;
        const a = json && !left.input.value.trim() ? '' : left.input.value;
        const b = json && !right.input.value.trim() ? '' : right.input.value;
        const options = json ? {} : {
            trim: $('optTrim').checked, lower: $('optCase').checked, empty: $('optEmpty').checked,
            dedupe: $('optDedupe').checked, sort: $('optSort').checked
        };
        const tooLong = a.length + b.length > 2000000;
        const errors = [];
        for (const pane of panes) {
            pane.changes.clear();
            pane.starts.clear();
            pane.invalidLine = -1;
            pane.lines = pane.input.value.split('\n', 20001);
            const error = !tooLong && validate(pane);
            if (!pane.input.value || json && !pane.input.value.trim()) pane.initial = true;
            else if (!error) pane.initial = false;
            pane.panel.classList.toggle('invalid', !!error);
            pane.input.setAttribute('aria-invalid', String(!!error));
            if (error) errors.push(error);
        }
        const result = errors.length ? { error: errors.join(' ') } : TextCompareDiff.compare(a, b, options);
        blocks = result.blocks || [];
        sites = [];
        $('summaryBar').hidden = !!result.error || (!a && !b);
        reason = '';
        if (result.error) {
            status(result.error, true);
        } else {
            const { totalA, totalB, same } = result;
            $('metricATotal').textContent = totalA;
            $('metricBTotal').textContent = totalB;
            $('metricSame').textContent = same;
            $('metricAMore').textContent = totalA - same;
            $('metricBMore').textContent = totalB - same;
            $('metricSimilarity').textContent = (same / Math.max(totalA, totalB, 1) * 100).toFixed(2) + '%';
            const skipped = options.empty && ((a && totalA < left.lines.length) || (b && totalB < right.lines.length));
            if (json) reason = 'JSON 模式不支持回传。';
            else if (options.sort || options.dedupe || skipped) reason = '排序、去重或忽略实际空行后无法保证原文位置，已禁用回传。';
            // 每个差异行算一处，导航按行计数；block 仍用于整段回传。
            // Filtered/sorted rows still point to the original physical lines.
            let afterA = 0, afterB = 0;
            for (const row of result.rows) {
                if (row.block === undefined) {
                    if (row.a) afterA = row.a.number;
                    if (row.b) afterB = row.b.number;
                    continue;
                }
                const siteIndex = sites.length;
                sites.push({
                    block: row.block,
                    a: row.a ? row.a.number - 1 : null,
                    b: row.b ? row.b.number - 1 : null,
                    aPos: row.a ? row.a.number - 1 : afterA,
                    bPos: row.b ? row.b.number - 1 : afterB
                });
                const block = blocks[row.block];
                if (row.a) {
                    block.a ??= row.a.number - 1;
                    left.changes.set(row.a.number - 1, { block: row.block, site: siteIndex, parts: row.left });
                    afterA = row.a.number;
                }
                if (row.b) {
                    block.b ??= row.b.number - 1;
                    right.changes.set(row.b.number - 1, { block: row.block, site: siteIndex, parts: row.right });
                    afterB = row.b.number;
                }
            }
            blocks.forEach((block, i) => {
                left.starts.set(block.a ?? block.lineA ?? block.fromA, i);
                right.starts.set(block.b ?? block.lineB ?? block.fromB, i);
            });
            const message = !a && !b ? '输入后自动比较。' : sites.length ? '点击行号定位差异。' : '两侧内容相同。';
            status([message, reason, result.simplified ? '大段或长行差异已简化，部分仅整行高亮。' : ''].filter(Boolean).join(' '));
        }
        navigate(index);
    }

    function schedule() {
        undo = null;
        clearTimeout(timer);
        tools.inert = document.querySelector('.gap').inert = true;
        timer = setTimeout(compare, 190);
    }

    function transfer(index, toRight) {
        if (timer || reason || !blocks[index]) return;
        const { fromA, fromB, toA, toB } = blocks[index];
        const a = left.input.value ? left.lines.slice() : [];
        const b = right.input.value ? right.lines.slice() : [];
        if (toRight) b.splice(fromB, toB - fromB, ...a.slice(fromA, toA));
        else a.splice(fromA, toA - fromA, ...b.slice(fromB, toB));
        const target = toRight ? right : left;
        const siteIndex = Math.max(0, sites.findIndex(site => site.block === index));
        undo = { target, value: target.input.value, index: siteIndex };
        replace(target, (toRight ? b : a).join('\n'));
        compare(siteIndex);
    }

    $('prevChange').onclick = () => navigate(current - 1, true);
    $('nextChange').onclick = () => navigate(current + 1, true);
    $('changeLines').onclick = e => {
        if (e.target.dataset.index !== undefined) navigate(Number(e.target.dataset.index), true);
    };
    for (const area of [document.querySelector('.gap'), document.querySelector('.mobile-transfer')]) {
        area.onclick = e => {
            const { to, block } = e.target.dataset;
            if (!to) return;
            const blockIndex = block !== undefined ? Number(block) : sites[current]?.block;
            if (blockIndex !== undefined) transfer(blockIndex, to === 'right');
        };
    }
    $('undoBtn').onclick = () => {
        if (!undo || timer) return;
        const { target, value, index } = undo;
        undo = null;
        replace(target, value);
        compare(index);
    };

    function updateSearch() {
        query = search.value && new RegExp(search.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');
    }
    search.oninput = () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            updateSearch();
            panes.forEach(pane => render(pane, true));
        }, 100);
    };
    function updateMode() {
        json = document.querySelector('input[name="mode"]:checked').value === 'json';
        document.querySelector('.text-options').hidden = json;
        document.querySelector('.json-options').hidden = !json;
        for (const pane of panes) pane.panel.querySelector('[data-action="format"]').hidden = !json;
        $('undoBtn').hidden = json;
    }
    document.querySelector('.control-panel').onchange = e => {
        if (e.target === search) return;
        updateMode();
        for (const pane of panes) {
            pane.formatError = '';
            if (json) arrange(pane);
        }
        schedule();
    };
    $('clearBtn').onclick = () => {
        for (const pane of panes) {
            replace(pane, '');
            pane.formatError = '';
        }
        search.value = '';
        updateSearch();
        undo = null;
        compare();
    };

    for (const pane of panes) {
        const { input, panel, label } = pane;
        const picker = panel.querySelector('[type="file"]');
        input.onscroll = () => {
            render(pane);
            if (pane.top === input.scrollTop) return;
            pane.top = input.scrollTop;
            scrollToLine(pane === left ? right : left, pane.top);
        };
        input.oninput = e => {
            pane.formatError = '';
            pane.loadSeq++;
            if (!input.value) pane.initial = true;
            if (json && !e.isComposing && (e.inputType === 'insertFromPaste' || pane.initial && /[}\]]\s*$/.test(input.value))) {
                arrange(pane);
            }
            schedule();
        };
        async function open(file) {
            if (!file) return;
            if (file.size > 6 * 1024 * 1024) {
                notify(`${label} 侧文件超过 6 MB，请拆分后再打开。`);
                return;
            }
            const seq = ++pane.loadSeq;
            try {
                const text = await file.text();
                if (seq !== pane.loadSeq) return;
                replace(pane, text);
                pane.formatError = '';
                arrange(pane);
                schedule();
            } catch {
                notify(`${label} 侧文件读取失败。`);
            }
        }
        picker.onchange = () => {
            open(picker.files[0]);
            picker.value = '';
        };
        panel.ondragover = e => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            panel.classList.add('drag-over');
        };
        panel.ondragleave = () => panel.classList.remove('drag-over');
        panel.ondrop = e => {
            panel.classList.remove('drag-over');
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            open(e.dataTransfer.files[0]);
        };
        panel.querySelector('.pane-head').onclick = async e => {
            const action = e.target.dataset.action;
            if (action === 'open') picker.click();
            if (action === 'clear' || action === 'format') {
                pane.formatError = '';
                if (action === 'clear') replace(pane, '');
                else arrange(pane, true);
                schedule();
            }
            if (action === 'copy') {
                try {
                    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(input.value);
                    else legacyCopy(input.value);
                    notify(`${label} 侧已复制。`);
                } catch {
                    try {
                        legacyCopy(input.value);
                        notify(`${label} 侧已复制。`);
                    } catch {
                        notify('复制失败，请检查剪贴板权限。');
                    }
                }
            }
            if (action === 'download') {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([input.value], { type: 'text/plain;charset=utf-8' }));
                link.download = `${label}.${json ? 'json' : 'txt'}`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            }
        };
        new ResizeObserver(() => render(pane, true)).observe(input);
    }
    updateMode();
    for (const pane of panes) {
        pane.formatError = '';
        if (json) arrange(pane);
    }
    updateSearch();
    compare();
});
