export const ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Parse `.env`-formatted text into `{ key, value }` entries.
 * Ignores blank lines, `#` comments, and lines without a valid `KEY=VALUE` pair.
 */
export function parseEnvText(text) {
    const entries = [];
    const seen = new Map();
    const lines = String(text || '').split(/\r?\n/);

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const withoutExport = trimmed.startsWith('export ')
            ? trimmed.slice(7).trimStart()
            : trimmed;

        const eqIndex = withoutExport.indexOf('=');
        if (eqIndex <= 0) continue;

        const key = withoutExport.slice(0, eqIndex).trim();
        if (!ENV_KEY_REGEX.test(key)) continue;

        const rawVal = withoutExport.slice(eqIndex + 1).trim();
        let value = rawVal;
        if (
            (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
            (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
        ) {
            const quote = rawVal[0];
            const inner = rawVal.slice(1, -1);
            value = quote === '"'
                ? inner
                    .replace(/\\n/g, '\n')
                    .replace(/\\r/g, '\r')
                    .replace(/\\t/g, '\t')
                    .replace(/\\"/g, '"')
                    .replace(/\\\\/g, '\\')
                : inner;
        }

        if (seen.has(key)) {
            entries[seen.get(key)].value = value;
        } else {
            seen.set(key, entries.length);
            entries.push({ key, value });
        }
    }

    return entries;
}

/**
 * Merge parsed `{ key, value }` entries into existing `envRows`.
 * Updates matching keys in place and appends new keys, optionally replacing
 * an empty placeholder row at `replaceIndex`.
 */
export function mergeEnvRows(existingRows, parsedEntries, replaceIndex = -1) {
    const rows = Array.isArray(existingRows)
        ? existingRows.map((row) => ({
            key: row?.key == null ? '' : String(row.key),
            value: row?.value == null ? '' : String(row.value),
        }))
        : [];

    const hasEmptyPlaceholder =
        replaceIndex >= 0 &&
        replaceIndex < rows.length &&
        !rows[replaceIndex].key.trim() &&
        rows[replaceIndex].value === '';

    let insertAt = hasEmptyPlaceholder ? replaceIndex : -1;
    if (hasEmptyPlaceholder) {
        rows.splice(replaceIndex, 1);
    }

    for (const entry of parsedEntries) {
        const existingIdx = rows.findIndex((row) => row.key.trim() === entry.key);
        if (existingIdx !== -1) {
            rows[existingIdx] = { key: entry.key, value: entry.value };
        } else if (insertAt >= 0) {
            rows.splice(insertAt, 0, { key: entry.key, value: entry.value });
            insertAt += 1;
        } else {
            rows.push({ key: entry.key, value: entry.value });
        }
    }

    return rows;
}
