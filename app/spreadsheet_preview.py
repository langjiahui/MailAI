"""Read-only, bounded Excel cell previews; never evaluate formulas or macros."""
import io
import zipfile

ROWS, COLS, SHEETS = 200, 40, 10


def preview_delimited(payload, suffix, target_row=0):
    from .spreadsheet_query import delimited_rows

    # Use logical CSV records, including quoted fields with newlines, just as in the query.
    target_row = max(0, min(int(target_row or 0), 1_000_000))
    start = max(6, target_row - 80) if target_row > ROWS else 6
    rows, numbers = [], []
    for number, row in enumerate(delimited_rows(payload, suffix[1:]), 1):
        if 5 < number < start:
            continue
        rows.append([cell[:1000] for cell in row[:COLS]])
        numbers.append(number)
        if len(rows) >= ROWS:
            break
    if target_row and target_row not in numbers:
        raise ValueError('Missing target row')
    return dict(kind='spreadsheet', sheets=[dict(name='Sheet1', rows=rows, row_numbers=numbers)],
                target_sheet='Sheet1', highlight_row=target_row,
                message='最多展示 200 条记录、40 列。行号按表格记录计算。')


def preview_workbook(payload, suffix, *, target_sheet='', target_row=0):
    sheets = []
    target_sheet = str(target_sheet or '').strip()[:120]
    target_row = max(0, min(int(target_row or 0), 1_000_000))
    windowed_any = False

    def text(value):
        return '' if value is None else str(value)[:1000]

    def selected_indices(names):
        indices = list(range(min(SHEETS, len(names))))
        if target_sheet:
            match = next((i for i, name in enumerate(names) if name.casefold() == target_sheet.casefold()), None)
            if match is None:
                raise ValueError('Missing target worksheet')
            if match >= SHEETS:
                indices[-1] = match
        return indices

    def wants_window(name, total_rows=None):
        if target_row <= ROWS:
            return False
        if isinstance(total_rows, int) and 0 < total_rows <= ROWS:
            return False
        if not target_sheet:
            return True
        return target_sheet.casefold() == name.casefold()

    if suffix == '.xlsx':
        from openpyxl import load_workbook
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            if sum(item.file_size for item in archive.infolist()) > 50 * 1024 * 1024:
                raise ValueError('Expanded workbook too large')
        book = load_workbook(io.BytesIO(payload), read_only=True, data_only=True, keep_links=False)
        try:
            worksheets = list(book.worksheets)
            for index in selected_indices([ws.title for ws in worksheets]):
                sheet = worksheets[index]
                max_col = min(sheet.max_column or COLS, COLS)
                if wants_window(sheet.title, sheet.max_row):
                    header_rows = []
                    header_nums = []
                    for rnum, row in enumerate(sheet.iter_rows(min_row=1, max_row=5, max_col=max_col, values_only=True), 1):
                        header_rows.append([text(v) for v in row])
                        header_nums.append(rnum)
                    eff_target = min(target_row, sheet.max_row) if (isinstance(sheet.max_row, int) and sheet.max_row > ROWS) else target_row
                    win_start = max(6, eff_target - 80)
                    win_end = win_start + (ROWS - len(header_rows)) - 1
                    win_rows = []
                    win_nums = []
                    for rnum, row in enumerate(sheet.iter_rows(min_row=win_start, max_row=win_end, max_col=max_col, values_only=True), win_start):
                        win_rows.append([text(v) for v in row])
                        win_nums.append(rnum)
                    if any(any(r) for r in win_rows):
                        windowed_any = True
                        sheets.append({'name': sheet.title, 'rows': header_rows + win_rows, 'row_numbers': header_nums + win_nums})
                        continue
                rows = [[text(v) for v in row] for row in sheet.iter_rows(
                    max_row=min(sheet.max_row or ROWS, ROWS),
                    max_col=max_col, values_only=True)]
                sheets.append({'name': sheet.title, 'rows': rows})
        finally:
            book.close()
    else:
        import xlrd
        book = xlrd.open_workbook(file_contents=payload, on_demand=True)
        try:
            for index in selected_indices(book.sheet_names()):
                sheet = book.sheet_by_index(index)
                ncols = min(sheet.ncols, COLS)
                if wants_window(sheet.name, sheet.nrows) and sheet.nrows > ROWS:
                    eff_target = min(target_row, sheet.nrows)
                    win_start = max(5, eff_target - 81)
                    win_end = min(sheet.nrows, win_start + (ROWS - 5))
                    row_indices = [*range(min(5, sheet.nrows)), *range(win_start, win_end)]
                    row_nums = [r + 1 for r in row_indices]
                    windowed_any = True
                else:
                    row_indices = list(range(min(sheet.nrows, ROWS)))
                    row_nums = None
                rows = []
                for r in row_indices:
                    row = []
                    for c in range(ncols):
                        cell = sheet.cell(r, c)
                        value = cell.value
                        if cell.ctype == xlrd.XL_CELL_DATE:
                            value = xlrd.xldate_as_datetime(value, book.datemode)
                        elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                            value = bool(value)
                        row.append(text(value))
                    rows.append(row)
                entry = {'name': sheet.name, 'rows': rows}
                if row_nums is not None:
                    entry['row_numbers'] = row_nums
                sheets.append(entry)
        finally:
            book.release_resources()
    for sheet in sheets:
        while sheet['rows'] and not any(sheet['rows'][-1]):
            sheet['rows'].pop()
            if 'row_numbers' in sheet:
                sheet['row_numbers'].pop()
    result = {
        'kind': 'spreadsheet',
        'sheets': sheets,
        'message': (
            f'已定位至第 {target_row} 行附近（含表头共展示最多 200 行）；公式显示已保存的结果，未缓存时留空。图表和完整格式请下载查看。'
            if windowed_any
            else '最多预览前 10 个工作表，每表前 200 行、40 列；公式显示已保存的结果，未缓存时留空。图表和完整格式请下载查看。'
        ),
    }
    if target_sheet:
        result['target_sheet'] = target_sheet
    if target_row > 0:
        result['highlight_row'] = target_row
    return result
