const TextCompareDiff = (() => {
    function items(raw, options) {
        if (!raw) return [];
        const seen = new Set();
        const result = [];
        const tokens = raw.split(/\r?\n/, 20001);
        if (tokens.length > 20000) return null;
        for (const [index, text] of tokens.entries()) {
            const number = index + 1;
            let key = options.trim ? text.trim() : text;
            if (options.lower) key = key.toLowerCase();
            if (options.empty && !key || options.dedupe && seen.has(key)) continue;
            seen.add(key);
            result.push({ text, key, number });
        }
        if (options.sort) result.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
        return result;
    }

    // Weighted LCS. A zero score forbids the pair.
    function matches(a, b, score) {
        const width = b.length + 1;
        const table = new Uint32Array((a.length + 1) * width);
        for (let i = a.length - 1; i >= 0; i--) {
            for (let j = b.length - 1; j >= 0; j--) {
                const k = i * width + j;
                table[k] = Math.max(table[k + width], table[k + 1],
                    table[k + width + 1] + score(a[i], b[j]));
            }
        }
        const pairs = [];
        let i = 0, j = 0;
        while (i < a.length && j < b.length) {
            const k = i * width + j;
            if (table[k] === table[k + width]) i++;
            else if (table[k] === table[k + 1]) j++;
            else pairs.push([i++, j++]);
        }
        return pairs;
    }

    function similarity(a, b) {
        const counts = new Map();
        for (const c of a.key.slice(0, 100)) counts.set(c, (counts.get(c) || 0) + 1);
        let common = 0;
        for (const c of b.key.slice(0, 100)) {
            if (counts.get(c)) {
                counts.set(c, counts.get(c) - 1);
                common++;
            }
        }
        return 1 + Math.round(100 * common / Math.max(1, Math.min(100, Math.max(a.key.length, b.key.length))));
    }

    function words(text) {
        return text.match(/[a-zA-Z_]+|\d+|\s+|./gu) || [];
    }

    function compare(left, right, options = {}) {
        if (left.length + right.length > 2000000) {
            return { error: '原文合计超过 200 万字符，请分段比较。' };
        }
        const a = items(left, options);
        const b = items(right, options);
        if (!a || !b) return { error: '单侧拆分超过 2 万项，请分段比较。' };
        const rows = [], blocks = [];
        let start = 0, endA = a.length, endB = b.length;
        while (start < endA && start < endB && a[start].key === b[start].key) start++;
        while (endA > start && endB > start && a[endA - 1].key === b[endB - 1].key) {
            endA--;
            endB--;
        }
        if (a.length + b.length > 20000 || (endA - start) * (endB - start) > 9000000) {
            return { error: '超过对比上限（合计 2 万项或去除相同首尾后两侧项数乘积超过 900 万），请分段比较。' };
        }
        // Physical line index for a filtered position, used when skipped lines shift array indices.
        function lineOf(list, index) {
            if (!list.length) return 0;
            return list[Math.min(index, list.length - 1)].number - 1;
        }
        let budget = 1000000, simplified = false;
        function change(x, y, block) {
            const row = { a: x, b: y, block };
            rows.push(row);
            if (!x || !y) return;
            if (x.text.length + y.text.length > 2000 || budget <= 0) {
                simplified = true;
                return;
            }
            const l = words(x.text), r = words(y.text);
            budget -= (l.length + 1) * (r.length + 1);
            if (budget < 0) {
                simplified = true;
                return;
            }
            const pairs = matches(l, r, (u, v) => options.lower ? u.toLowerCase() === v.toLowerCase() : u === v);
            function parts(tokens, side) {
                const same = new Set(pairs.map(pair => pair[side]));
                return tokens.map((text, index) => ({ text, changed: !same.has(index) }));
            }
            row.left = parts(l, 0);
            row.right = parts(r, 1);
        }

        let i = 0, j = 0;
        function equal() {
            rows.push({ a: a[i++], b: b[j++] });
        }
        while (i < start) equal();
        const anchors = matches(a.slice(start, endA), b.slice(start, endB), (x, y) => x.key === y.key);
        anchors.push([endA - start, endB - start]);
        let pairBudget = 30000;
        for (const [u, v] of anchors) {
            const toA = start + u, toB = start + v;
            if (i !== toA || j !== toB) {
                const block = blocks.length;
                blocks.push({ start: rows.length, fromA: i, fromB: j, toA, toB, lineA: lineOf(a, i), lineB: lineOf(b, j) });
                const cost = (toA - i) * (toB - j);
                if (cost && cost <= pairBudget) {
                    pairBudget -= cost;
                    const baseA = i, baseB = j;
                    for (const [p, q] of matches(a.slice(i, toA), b.slice(j, toB), similarity)) {
                        while (i < baseA + p) change(a[i++], null, block);
                        while (j < baseB + q) change(null, b[j++], block);
                        change(a[i++], b[j++], block);
                    }
                } else if (cost) {
                    simplified = true;
                    budget = 0;
                    while (i < toA && j < toB) change(a[i++], b[j++], block);
                }
                while (i < toA) change(a[i++], null, block);
                while (j < toB) change(null, b[j++], block);
            }
            if (i < endA) equal();
        }
        while (i < a.length) equal();
        const same = rows.filter(row => row.block === undefined).length;
        return { rows, blocks, simplified, totalA: a.length, totalB: b.length, same };
    }
    return { compare };
})();
if (typeof module !== 'undefined') module.exports = TextCompareDiff;
