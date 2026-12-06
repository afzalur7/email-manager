/** Rows as text for a spreadsheet. */

const cell = (value) => {
    const text = value == null ? '' : String(value);
    // A cell with a comma, quote or line break in it is quoted, with its quotes doubled.
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** @param {{ label: string, value: string | ((row: any) => any) }[]} columns  `value` is a row's field, or a function of the row. */
export function toCsv(columns, rows) {
    const line = (row) => columns.map((column) => cell(typeof column.value === 'function' ? column.value(row) : row[column.value])).join(',');
    return [columns.map((column) => cell(column.label)).join(','), ...rows.map(line)].join('\r\n');
}

/** Offer rows to be saved as a CSV file. */
export function downloadCsv(filename, columns, rows) {
    // The mark at the start lets Excel recognise the text as UTF-8.
    const blob = new Blob([`\ufeff${toCsv(columns, rows)}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}
