#!/usr/bin/env python3
import csv
import hashlib
import json
import os
import posixpath
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
import zlib
from contextvars import ContextVar
from dataclasses import dataclass, field
from itertools import islice
from pathlib import Path
from urllib.parse import unquote, urlsplit


LOCALE = ContextVar("locale", default="zh-TW")
MESSAGES = {'zh-TW': {'panel_title': '文件頁數、大綱與資料表摘要',
           'missing': '無法讀取文件。',
           'corrupt': '文件已毀損或格式不正確。',
           'encrypted': '文件已加密，未讀取內容。',
           'file_too_large': '文件超過 {limit} MiB 上限。',
           'legacy_office': '文件已加密或屬於舊版 Office 格式，未讀取內容。',
           'expanded_too_large': '文件解壓後超過 {limit} MiB 上限。',
           'column': '第 {index} 欄',
           'pdf_timeout': 'PDF 處理逾時。',
           'missing_pdf_tools': '找不到 pdfinfo 與 pdftotext，無法讀取 PDF。',
           'data_rows': '資料列',
           'unsupported_document': '不支援這種文件格式。',
           'format': '格式',
           'title': '標題',
           'reason': '未讀取原因',
           'page_count': '頁數',
           'slide_count': '投影片數',
           'sheet_count': '工作表數',
           'row_count': '列數',
           'column_count': '欄數',
           'text_layer': '可檢索文字層',
           'element_count': '元素數',
           'version': '版本',
           'yes': '是',
           'no': '否',
           'properties': '基本屬性',
           'outline': '大綱與標題',
           'sheets': '工作表',
           'name': '名稱',
           'property': '屬性',
           'value': '值',
           'slide': '投影片',
           'text': '文字',
           'element': '元素',
           'invalid_stage': '請提供專案之外的主程式暫存目錄。',
           'unsupported_preview': '不支援預覽這種文件格式。',
           'invalid_page': '請選擇有效頁碼。',
           'invalid_size': '預覽寬高必須介於 64 到 4096 像素。',
           'no_image': '未產生圖片',
           'missing_pdftoppm': '找不到 pdftoppm，請安裝 Poppler。',
           'preview_failed': '無法產生這一頁的預覽。',
           'import_limit': '來源資料夾超過 2000 個檔案或 512 MiB，請分批匯入。',
           'import_filename': '來源資料夾包含無法匯入的檔名。',
           'import_empty': '來源資料夾沒有可匯入的檔案',
           'import_destination': '匯入目的地須為專案內的相對路徑。',
           'import_source': '請選擇可讀取且不包含暫存目錄的來源資料夾。',
           'import_list_limit': '匯入清單過大，請分批匯入。',
           'import_read': '無法讀取來源資料夾或暫存匯入檔案。',
           'broken_link': '找不到相對連結所指向的檔案：{target}。',
           'check_limit': '健檢結果過多，請分批檢查。',
           'capability': '不支援握手要求的能力。',
           'method': '不支援這個外掛方法。'},
 'zh-CN': {'panel_title': '文档页数、大纲与数据表摘要',
           'missing': '无法读取文档。',
           'corrupt': '文档已损坏或格式不正确。',
           'encrypted': '文档已加密，未读取内容。',
           'file_too_large': '文档超过 {limit} MiB 上限。',
           'legacy_office': '文档已加密或属于旧版 Office 格式，未读取内容。',
           'expanded_too_large': '文档解压后超过 {limit} MiB 上限。',
           'column': '第 {index} 列',
           'pdf_timeout': 'PDF 处理超时。',
           'missing_pdf_tools': '找不到 pdfinfo 与 pdftotext，无法读取 PDF。',
           'data_rows': '数据行',
           'unsupported_document': '不支持这种文档格式。',
           'format': '格式',
           'title': '标题',
           'reason': '未读取原因',
           'page_count': '页数',
           'slide_count': '幻灯片数',
           'sheet_count': '工作表数',
           'row_count': '行数',
           'column_count': '列数',
           'text_layer': '可检索文本层',
           'element_count': '元素数',
           'version': '版本',
           'yes': '是',
           'no': '否',
           'properties': '基本属性',
           'outline': '大纲与标题',
           'sheets': '工作表',
           'name': '名称',
           'property': '属性',
           'value': '值',
           'slide': '幻灯片',
           'text': '文本',
           'element': '元素',
           'invalid_stage': '请提供项目之外的主程序暂存目录。',
           'unsupported_preview': '不支持预览这种文档格式。',
           'invalid_page': '请选择有效页码。',
           'invalid_size': '预览宽高必须介于 64 到 4096 像素。',
           'no_image': '未生成图像',
           'missing_pdftoppm': '找不到 pdftoppm，请安装 Poppler。',
           'preview_failed': '无法生成这一页的预览。',
           'import_limit': '来源文件夹超过 2000 个文件或 512 MiB，请分批导入。',
           'import_filename': '来源文件夹包含无法导入的文件名。',
           'import_empty': '来源文件夹没有可导入的文件',
           'import_destination': '导入目标必须是项目内的相对路径。',
           'import_source': '请选择可读取且不包含暂存目录的来源文件夹。',
           'import_list_limit': '导入清单过大，请分批导入。',
           'import_read': '无法读取来源文件夹或暂存导入文件。',
           'broken_link': '找不到相对链接指向的文件：{target}。',
           'check_limit': '体检结果过多，请分批检查。',
           'capability': '不支持握手请求的能力。',
           'method': '不支持这个插件方法。'},
 'en': {'panel_title': 'Document pages, outline, and table summary',
        'missing': 'Unable to read document.',
        'corrupt': 'Document is damaged or has an invalid format.',
        'encrypted': 'Document is encrypted; content was not read.',
        'file_too_large': 'Document exceeds the {limit} MiB limit.',
        'legacy_office': 'Document is encrypted or uses a legacy Office format; content was not read.',
        'expanded_too_large': 'Document exceeds the {limit} MiB limit after decompression.',
        'column': 'Column {index}',
        'pdf_timeout': 'PDF processing timed out.',
        'missing_pdf_tools': 'Cannot read PDF: pdfinfo and pdftotext were not found.',
        'data_rows': 'Data rows',
        'unsupported_document': 'This document format is not supported.',
        'format': 'Format',
        'title': 'Title',
        'reason': 'Reason not read',
        'page_count': 'Pages',
        'slide_count': 'Slides',
        'sheet_count': 'Sheets',
        'row_count': 'Rows',
        'column_count': 'Columns',
        'text_layer': 'Searchable text layer',
        'element_count': 'Elements',
        'version': 'Version',
        'yes': 'Yes',
        'no': 'No',
        'properties': 'Properties',
        'outline': 'Outline and headings',
        'sheets': 'Sheets',
        'name': 'Name',
        'property': 'Property',
        'value': 'Value',
        'slide': 'Slide',
        'text': 'Text',
        'element': 'Element',
        'invalid_stage': 'Provide a host staging directory outside the project.',
        'unsupported_preview': 'Preview is not supported for this document format.',
        'invalid_page': 'Select a valid page number.',
        'invalid_size': 'Preview width and height must be between 64 and 4096 pixels.',
        'no_image': 'No image generated',
        'missing_pdftoppm': 'pdftoppm not found. Install Poppler.',
        'preview_failed': 'Unable to generate a preview of this page.',
        'import_limit': 'Source folder exceeds 2000 files or 512 MiB. Import in batches.',
        'import_filename': 'Source folder contains a file name that cannot be imported.',
        'import_empty': 'Source folder has no files to import',
        'import_destination': 'Import destination must be a project-relative path.',
        'import_source': 'Select a readable source folder that does not contain the staging directory.',
        'import_list_limit': 'Import list is too large. Import in batches.',
        'import_read': 'Unable to read the source folder or stage imported files.',
        'broken_link': 'File not found for relative link: {target}.',
        'check_limit': 'Too many check results. Check in batches.',
        'capability': 'A required handshake capability is not supported.',
        'method': 'This extension method is not supported.'}}


def tr(key, **values):
    return MESSAGES.get(LOCALE.get(), MESSAGES["zh-TW"])[key].format(**values)

RULE_ID = "docs/broken-relative-link"
OFFICE = {"xlsx", "pptx", "docx"}
ROOT_PART = {"xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml", "docx": "word/document.xml"}
CHECK_FORMAT = {"md", "docx", "pptx", "pdf"}
TOOL_DIR = Path("/usr/bin")
CAPABILITIES = {"worktree_file", "stage_write"}
MAX_FILE_MB = 128
MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024
MAX_REPLY = 4 * 1024 * 1024 - 1024
MAX_IMPORT_FILES = 2000
MAX_IMPORT_BYTES = 512 * 1024 * 1024
EXCERPT_SIZE = 65536
SUMMARY_ITEMS = 24
TABLE_ROWS = 5
TABLE_COLUMNS = 12
FILE_ERRORS = (OSError, ValueError, ET.ParseError, csv.Error, zipfile.BadZipFile, zlib.error, NotImplementedError)
REASON_KEYS = {
    "missing", "corrupt", "encrypted", "file_too_large", "legacy_office",
    "expanded_too_large", "pdf_timeout", "missing_pdf_tools", "unsupported_document",
    "preview_failed",
}


def reason_text(reason):
    if isinstance(reason, str) and reason in REASON_KEYS:
        return tr(reason, limit=MAX_FILE_MB)
    return str(reason)


class DocumentError(Exception):
    pass


class RequestError(Exception):
    pass


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def wire_size(value):
    return len(json_text(value).encode("utf-8"))


def extension(name):
    return Path(name).suffix.lower()[1:]


def normal_relative(name):
    return (all(part not in ("", ".", "..") for part in name.split("/"))
            and "\\" not in name and not any(unicodedata.category(c) in ("Cc", "Cs") for c in name))


def inside(root, name):
    if not normal_relative(name):
        return None
    path = root / name
    try:
        return path if path.resolve().is_relative_to(root) else None
    except (OSError, RuntimeError, ValueError):
        return None


def checked_file(root, name):
    path = inside(root, name)
    if path is None or not path.is_file():
        raise DocumentError("missing")
    if path.stat().st_size > MAX_FILE_BYTES:
        raise DocumentError("file_too_large")
    return path


def link_target(root, name, address):
    try:
        uri = urlsplit(address.strip())
    except ValueError:
        return None
    if uri.scheme in ("http", "https", "mailto", "ftp") or (not uri.scheme and uri.netloc):
        return (address.strip(), False)
    if uri.scheme not in ("", "file") or uri.netloc:
        return None
    path = unquote(uri.path).replace("\\", "/")
    if not path or path.startswith("/") or re.match(r"^[a-zA-Z]:", path):
        return None
    target = posixpath.normpath(posixpath.join(posixpath.dirname(name), path))
    return (target, True) if inside(root, target) is not None else None


@dataclass
class Document:
    facets: dict
    excerpt: str = ""
    outline: list = field(default_factory=list)
    tables: list = field(default_factory=list)
    rows: list = field(default_factory=list)

    def add_text(self, text):
        remaining = EXCERPT_SIZE - len(self.excerpt)
        if remaining:
            words = []
            for match in re.finditer(r"\S+", text):
                separator = bool(self.excerpt or words)
                word = match.group(0)[:remaining - separator]
                if word:
                    words.append(word)
                remaining -= len(word) + separator
                if remaining <= 0:
                    break
            if words:
                self.excerpt += (" " if self.excerpt else "") + " ".join(words)

    def add_title(self, title):
        if title and len(self.outline) < SUMMARY_ITEMS:
            self.outline.append(title[:160])


def tag_name(tag):
    return tag.rsplit("}", 1)[-1]


def local_attr(element, name):
    return next((value for key, value in element.attrib.items() if tag_name(key) == name), None)


def elements(node, name):
    return (item for item in node.iter() if tag_name(item.tag) == name)


def read_xml(archive, part):
    with archive.open(part) as data:
        return ET.parse(data).getroot()


def xml_records(archive, part, name):
    with archive.open(part) as data:
        stack = []
        for event, node in ET.iterparse(data, ("start", "end")):
            if event == "start":
                stack.append(node)
                continue
            stack.pop()
            if tag_name(node.tag) == name:
                yield node
                if stack:
                    stack[-1].remove(node)


def open_office(path):
    with path.open("rb") as data:
        if data.read(8) == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
            raise DocumentError("legacy_office")
    archive = zipfile.ZipFile(path)
    entries = archive.infolist()
    if any(entry.flag_bits & 1 for entry in entries):
        archive.close()
        raise DocumentError("encrypted")
    if sum(entry.file_size for entry in entries) > MAX_FILE_BYTES:
        archive.close()
        raise DocumentError("expanded_too_large")
    return archive


def relationships(archive, part):
    directory, name = posixpath.split(part)
    rels = posixpath.join(directory, "_rels", name + ".rels")
    if rels not in archive.NameToInfo:
        return ()
    return elements(read_xml(archive, rels), "Relationship")


def child_parts(archive, part, kind):
    return {rel.attrib["Id"]: posixpath.normpath(posixpath.join(posixpath.dirname(part), unquote(rel.attrib["Target"]))).lstrip("/")
            for rel in relationships(archive, part) if rel.get("Type", "").endswith("/" + kind)
            and rel.get("TargetMode") != "External" and "Id" in rel.attrib and "Target" in rel.attrib}


def office_links(archive):
    for part in archive.namelist():
        if part.endswith(".rels"):
            for rel in elements(read_xml(archive, part), "Relationship"):
                if rel.get("Type", "").endswith("/hyperlink") and (address := rel.get("Target")):
                    yield address, None


def joined_text(node, local_tag="t", separator=""):
    return separator.join(element.text for element in elements(node, local_tag) if element.text)


def docx(archive, doc):
    part = ROOT_PART["docx"]
    styles = {}
    if "word/styles.xml" in archive.NameToInfo:
        for style in elements(read_xml(archive, "word/styles.xml"), "style"):
            style_id = local_attr(style, "styleId")
            styles[style_id] = ((local_attr(next(elements(style, "name"), style), "val") or style_id or "").lower(),
                                next(elements(style, "outlineLvl"), None) is not None)
    parts = [part]
    parts.extend(name for name in archive.namelist()
                 if re.fullmatch(r"word/(?:header\d+|footer\d+|footnotes|endnotes)\.xml", name))
    for name in parts:
        for paragraph in xml_records(archive, name, "p"):
            content = "".join((item.text or "") if tag_name(item.tag) == "t" else " "
                              for item in paragraph.iter() if tag_name(item.tag) in ("t", "br", "tab"))
            doc.add_text(content)
            if name == part:
                style = local_attr(next(elements(paragraph, "pStyle"), paragraph), "val") or ""
                label, is_heading = styles.get(style, (style.lower(), False))
                if label == "title" and content:
                    doc.facets.setdefault("title", content[:160])
                if (is_heading or label == "title" or label.startswith("heading")
                        or next(elements(paragraph, "outlineLvl"), None) is not None):
                    doc.add_title(content)
    if doc.outline:
        doc.facets["headings"] = doc.outline


def pptx(archive, doc, inspect):
    part = ROOT_PART["pptx"]
    slides = child_parts(archive, part, "slide")
    slide_ids = list(elements(read_xml(archive, part), "sldId"))
    doc.facets["slide_count"] = len(slide_ids)
    for index, element in enumerate(slide_ids, 1):
        rel_id = next((value for key, value in element.attrib.items() if key.endswith("}id")), None)
        slide = read_xml(archive, slides[rel_id])
        title = ""
        for shape in elements(slide, "sp"):
            placeholder = next(elements(shape, "ph"), None)
            if placeholder is not None and placeholder.get("type") in ("title", "ctrTitle"):
                title = joined_text(shape, separator=" ").strip()
                break
        paragraphs = [value for item in elements(slide, "p") if (value := joined_text(item))]
        for value in paragraphs:
            doc.add_text(value)
        title = title or (paragraphs[0] if paragraphs else "")
        doc.add_title(title)
        if inspect and index <= SUMMARY_ITEMS:
            doc.rows.append([index, title[:160], " ".join(paragraphs)[:300]])
    doc.facets["slide_titles"] = doc.outline


def spreadsheet_value(cell, shared):
    kind = cell.get("t")
    if kind == "inlineStr":
        return joined_text(cell)
    value = joined_text(cell, "v")
    if kind == "s" and value:
        index = int(value)
        if not 0 <= index < len(shared):
            raise ValueError(index)
        return shared[index]
    if kind == "b":
        return {"0": "FALSE", "1": "TRUE"}.get(value, value)
    return value or joined_text(cell, "f")


def spreadsheet_column(cell, fallback):
    match = re.match(r"[A-Z]+", cell.get("r", ""))
    if not match:
        return fallback
    index = 0
    for char in match[0]:
        index = index * 26 + ord(char) - 64
    return index - 1


def panel_columns(count):
    return [tr("column", index=index) for index in range(1, count + 1)]


def xlsx(archive, doc, inspect):
    part = ROOT_PART["xlsx"]
    sheets = child_parts(archive, part, "worksheet")
    chart_sheets = child_parts(archive, part, "chartsheet")
    shared = []
    if "xl/sharedStrings.xml" in archive.NameToInfo:
        shared = [joined_text(node) for node in xml_records(archive, "xl/sharedStrings.xml", "si")]
    items = []
    total_rows = 0
    sheet_nodes = list(elements(read_xml(archive, part), "sheet"))
    for sheet in sheet_nodes:
        name = sheet.attrib["name"][:160]
        rel_id = next((value for key, value in sheet.attrib.items() if key.endswith("}id")), None)
        rows = []
        row_count = 0
        if rel_id not in sheets and rel_id not in chart_sheets:
            raise KeyError(rel_id)
        records = xml_records(archive, sheets[rel_id], "row") if rel_id in sheets else ()
        for row in records:
            row_count += 1
            sample = inspect and len(rows) < TABLE_ROWS and len(doc.tables) < SUMMARY_ITEMS
            if not sample and len(doc.excerpt) >= EXCERPT_SIZE:
                continue
            values = []
            index = 0
            for cell in elements(row, "c"):
                value = spreadsheet_value(cell, shared)
                doc.add_text(value)
                if sample:
                    index = spreadsheet_column(cell, index)
                    if len(values) <= index < TABLE_COLUMNS:
                        values.extend([""] * (index - len(values)))
                        values.append(value[:160])
                    index += 1
            if sample:
                rows.append(values)
        total_rows += row_count
        if len(items) < SUMMARY_ITEMS:
            items.append({"name": name, "row_count": row_count})
            if inspect and rows:
                doc.tables.append((name, rows))
    doc.facets.update(sheet_count=len(sheet_nodes), row_count=total_rows, sheets=items)


def pdf_tool(name, path, *options, suffix=()):
    tool = TOOL_DIR / name
    if not tool.is_file():
        return None
    try:
        run = subprocess.run([tool, *options, path, *suffix], capture_output=True, timeout=5,
                             env={**os.environ, "LC_ALL": "C"})
    except subprocess.TimeoutExpired as error:
        raise DocumentError("pdf_timeout") from error
    if run.returncode:
        raise DocumentError("encrypted" if b"password" in run.stderr.lower() else "corrupt")
    return run.stdout


def pdf_facts(path, doc):
    metadata = pdf_tool("pdfinfo", path)
    if metadata is None:
        return
    fields = dict(line.split(":", 1) for line in metadata.decode("utf-8", "replace").splitlines() if ":" in line)
    if fields.get("Encrypted", "").strip().startswith("yes"):
        raise DocumentError("encrypted")
    doc.facets["page_count"] = int(fields["Pages"].strip())
    if title := fields.get("Title", "").strip():
        doc.facets["title"] = title[:160]


def pdf_outline(path, doc):
    data = pdf_tool("pdftohtml", path, "-xml", "-stdout", "-i", "-f", "1", "-l", "1")
    if data is not None:
        outline = ET.fromstring(data).find("outline")
        if outline is not None:
            for item in islice(outline.iter("item"), SUMMARY_ITEMS):
                doc.add_title("".join(item.itertext()))


def pdf_links(path):
    data = pdf_tool("pdfinfo", path, "-url")
    if data is not None:
        for line in data.decode("utf-8", "replace").splitlines():
            fields = line.split(None, 2)
            if len(fields) == 3 and fields[0].isdigit():
                yield fields[2], None
    marker = "repograph-internal-document"
    try:
        data = pdf_tool("pdftohtml", path, "-xml", "-stdout", "-i", "-nomerge", suffix=(marker,))
        if data is not None:
            for element in ET.fromstring(data).iter("a"):
                if (address := element.get("href")) and not address.startswith(marker + ".html#"):
                    yield address, None
    except (DocumentError, ET.ParseError):
        return


def pdf(path, doc, inspect):
    pdf_facts(path, doc)
    text = pdf_tool("pdftotext", path, "-enc", "UTF-8", "-l", "64", suffix=("-",))
    if text is not None:
        doc.add_text(text.decode("utf-8", "replace"))
        doc.facets["has_text_layer"] = bool(doc.excerpt)
    elif not doc.facets.get("page_count"):
        doc.facets["reason"] = "missing_pdf_tools"
    if inspect:
        pdf_outline(path, doc)


def read_csv(path, doc, inspect):
    width = 0
    count = 0
    rows = []
    with path.open(encoding="utf-8-sig", newline="") as data:
        for row in csv.reader(data, strict=True):
            if any("\x00" in cell for cell in row):
                raise ValueError("nul")
            count += 1
            width = max(width, len(row))
            if len(doc.excerpt) < EXCERPT_SIZE:
                doc.add_text(" ".join(row))
            if inspect and len(rows) < TABLE_ROWS:
                rows.append([value[:160] for value in row[:TABLE_COLUMNS]])
    doc.facets.update(row_count=count, column_count=width)
    if rows:
        doc.tables.append((tr("data_rows"), rows))


def excalidraw(path, doc, inspect):
    with path.open(encoding="utf-8-sig") as data:
        scene = json.load(data)
    if not isinstance(scene, dict) or scene.get("type") != "excalidraw" or not isinstance(scene.get("elements"), list):
        raise ValueError("scene")
    if type(scene.get("version")) is int:
        doc.facets["version"] = scene["version"]
    count = 0
    for item in scene["elements"]:
        if not isinstance(item, dict):
            raise ValueError("element")
        if item.get("isDeleted"):
            continue
        count += 1
        kind = item.get("type", "")
        text = item.get("originalText", item.get("text", ""))
        if isinstance(text, str):
            doc.add_text(text)
            doc.add_title(text)
        if inspect and len(doc.rows) < SUMMARY_ITEMS:
            doc.rows.append([kind[:40] if isinstance(kind, str) else "", text[:300] if isinstance(text, str) else ""])
    doc.facets["element_count"] = count
    return ((item["link"], None) for item in scene["elements"]
            if not item.get("isDeleted") and isinstance(item.get("link"), str))


def extract_refs(root, name, links):
    result = []
    seen = set()
    for raw, _ in links:
        if (link := link_target(root, name, raw)) is not None:
            target, _ = link
            if target not in seen and len(target.encode("utf-8")) <= 1024:
                seen.add(target)
                result.append({"target": target, "kind": "hyperlink"})
                if len(result) == SUMMARY_ITEMS:
                    break
    return result


def read_document(root, name, *, inspect=False):
    fmt = extension(name)
    doc = Document({"format": fmt})
    refs = []
    try:
        path = checked_file(root, name)
        if fmt in OFFICE:
            with open_office(path) as archive:
                if "docProps/core.xml" in archive.NameToInfo:
                    title = joined_text(read_xml(archive, "docProps/core.xml"), "title").strip()
                    if title:
                        doc.facets["title"] = title[:160]
                if fmt == "docx":
                    docx(archive, doc)
                elif fmt == "pptx":
                    pptx(archive, doc, inspect)
                else:
                    xlsx(archive, doc, inspect)
                if not inspect:
                    refs = extract_refs(root, name, office_links(archive))
        elif fmt == "pdf":
            pdf(path, doc, inspect)
            if not inspect and "reason" not in doc.facets:
                refs = extract_refs(root, name, pdf_links(path))
        elif fmt == "csv":
            read_csv(path, doc, inspect)
        elif fmt == "excalidraw":
            links = excalidraw(path, doc, inspect)
            if not inspect:
                refs = extract_refs(root, name, links)
        else:
            raise DocumentError("unsupported_document")
    except DocumentError as error:
        return Document({"format": fmt, "reason": str(error)}), []
    except (*FILE_ERRORS, KeyError):
        return Document({"format": fmt, "reason": "corrupt"}), []
    return doc, refs


def extract_batch(root, files):
    items = []
    limit = MAX_REPLY // max(1, len(files))
    for file in files:
        name = file["path"]
        doc, refs = read_document(root, name)
        item = {"path": name, "facets": doc.facets}
        if doc.excerpt:
            item["text_excerpt"] = doc.excerpt
        if "reason" not in doc.facets:
            item["refs"] = refs
        while refs and wire_size(item) > limit:
            refs.pop()
        while "text_excerpt" in item and wire_size(item) > limit:
            text = item["text_excerpt"]
            if len(text) > 1:
                item["text_excerpt"] = text[:len(text) // 2]
            else:
                del item["text_excerpt"]
        items.append(item)
    return {"items": items}


def panel_table(label, rows):
    width = max(map(len, rows))
    return {"kind": "table", "label": label, "columns": panel_columns(width),
            "rows": [row + [""] * (width - len(row)) for row in rows]}


def inspect_target(root, params):
    doc, _ = read_document(root, params["path"], inspect=True)
    labels = {"format": tr("format"), "title": tr("title"), "reason": tr("reason"), "page_count": tr("page_count"),
              "slide_count": tr("slide_count"), "sheet_count": tr("sheet_count"), "row_count": tr("row_count"),
              "column_count": tr("column_count"), "has_text_layer": tr("text_layer"), "element_count": tr("element_count"), "version": tr("version")}
    entries = [[label, tr("yes") if value is True else tr("no") if value is False
                else reason_text(value) if key == "reason" else str(value)]
               for key, label in labels.items() if (value := doc.facets.get(key)) is not None]
    blocks = [{"kind": "kv", "label": tr("properties"), "entries": entries}]
    if doc.outline:
        blocks.append({"kind": "tree", "label": tr("outline"), "entries": doc.outline})
    if sheets := doc.facets.get("sheets"):
        blocks.append({"kind": "table", "label": tr("sheets"), "columns": [tr("name"), tr("row_count")],
                       "rows": [[sheet["name"], sheet["row_count"]] for sheet in sheets]})
    blocks.extend(panel_table(label, rows) for label, rows in doc.tables)
    return {"title": tr("panel_title"), "blocks": blocks}


def staging_root(root, params):
    stage = Path(params["stage_dir"]).resolve()
    if not stage.is_dir() or stage.is_relative_to(root):
        raise RequestError("invalid_stage", tr("invalid_stage"))
    return stage


def render_preview(root, params):
    name = params["path"]
    fmt = extension(name)
    mode = params["mode"]
    result = {"path": name, "mode": mode}
    if fmt not in {"pdf", "pptx", "excalidraw"}:
        raise RequestError("unsupported_format", tr("unsupported_preview"))
    if fmt != "pdf" or mode == "table_grid":
        doc, _ = read_document(root, name, inspect=True)
        columns = {"pptx": [tr("slide"), tr("title"), tr("text")], "excalidraw": [tr("element"), tr("text")]}
        data = {"columns": columns.get(fmt, [tr("property"), tr("value")]), "rows": doc.rows}
        if fmt == "pdf" or "reason" in doc.facets:
            data = {"columns": [tr("property"), tr("value")], "rows": [[tr("page_count"), doc.facets["page_count"]]] if "page_count" in doc.facets else []}
            if reason := doc.facets.get("reason"):
                data["rows"].append([tr("reason"), reason_text(reason)])
        result.update(data, mode="table_grid")
        if count := doc.facets.get("slide_count") or doc.facets.get("page_count"):
            result["page_count"] = count
        return result
    try:
        path = checked_file(root, name)
        doc = Document({"format": fmt})
        pdf_facts(path, doc)
        count = doc.facets.get("page_count")
        page = params.get("page", 1)
        if type(page) is not int or page < 1 or count is not None and page > count:
            raise RequestError("invalid_page", tr("invalid_page"))
        width, height = params.get("width", 1024), params.get("height")
        if any(type(side) is not int or not 64 <= side <= 4096 for side in (width, height) if side is not None):
            raise RequestError("invalid_size", tr("invalid_size"))
        if not (TOOL_DIR / "pdftoppm").is_file():
            result.update(mode="table_grid", columns=[tr("property"), tr("value")], rows=[[tr("no_image"), tr("missing_pdftoppm")]])
        else:
            stage = staging_root(root, params)
            with tempfile.NamedTemporaryFile(dir=stage, prefix=f"page-{page}-", suffix=".png", delete=False) as data:
                frame = Path(data.name)
            try:
                pdf_tool("pdftoppm", path, "-f", str(page), "-l", str(page), "-singlefile", "-png",
                         "-scale-to-x", str(width), "-scale-to-y", str(height or -1), suffix=(frame.with_suffix(""),))
                with frame.open("rb") as data:
                    header = data.read(24)
                if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
                    raise DocumentError("preview_failed")
                width, height = struct.unpack(">II", header[16:24])
            except (DocumentError, OSError):
                frame.unlink()
                raise
            result.update(artifact_file=frame.name, mime="image/png", width=width, height=height)
        if count:
            result["page_count"] = count
    except DocumentError as error:
        result.update(mode="table_grid", columns=[tr("property"), tr("value")], rows=[[tr("reason"), reason_text(str(error))]])
    except (*FILE_ERRORS, KeyError):
        result.update(mode="table_grid", columns=[tr("property"), tr("value")], rows=[[tr("reason"), tr("corrupt")]])
    return result


def import_files(source):
    def fail(error):
        raise error

    files = []
    size = 0
    for directory, dirs, names in os.walk(source, onerror=fail):
        dirs[:] = [name for name in dirs if not name.startswith(".")]
        for name in names:
            if name.startswith("."):
                continue
            path = Path(directory) / name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode):
                continue
            size += info.st_size
            if len(files) == MAX_IMPORT_FILES or size > MAX_IMPORT_BYTES:
                raise RequestError("quota_exceeded", tr("import_limit"))
            relative = path.relative_to(source).as_posix()
            if not normal_relative(relative):
                raise RequestError("invalid_source", tr("import_filename"))
            files.append((relative, path))
    if not files:
        raise RequestError("invalid_source", tr("import_empty"))
    files.sort()
    return files


def stage_import(root, params):
    stage = staging_root(root, params)
    source = Path(params["source_ref"]).resolve()
    prefix = params["dest_prefix"]
    if not normal_relative(prefix):
        raise RequestError("invalid_source", tr("import_destination"))
    if not source.is_dir() or stage.is_relative_to(source) or source.is_relative_to(stage):
        raise RequestError("invalid_source", tr("import_source"))

    items = []
    seen = set()
    reply_size = 0
    session = None
    try:
        files = import_files(source)
        session = Path(tempfile.mkdtemp(dir=stage, prefix="import-"))
        for relative, path in files:
            with path.open("rb") as data:
                digest = hashlib.file_digest(data, "sha256").digest()
                if digest in seen:
                    continue
                staged = session / str(len(items)) / path.name
                item = {"dest_path": f"{prefix}/{relative}", "staged_file": str(staged),
                        "derived_from": relative}
                reply_size += wire_size(item) + 1
                if reply_size > MAX_REPLY:
                    raise RequestError("quota_exceeded", tr("import_list_limit"))
                staged.parent.mkdir()
                data.seek(0)
                with staged.open("xb") as out:
                    shutil.copyfileobj(data, out)
                seen.add(digest)
                items.append(item)
    except (OSError, RequestError) as error:
        if session is not None:
            shutil.rmtree(session)
        if isinstance(error, RequestError):
            raise
        raise RequestError("invalid_source", tr("import_read")) from error
    return {"staged_items": items, "dedup_skipped": len(files) - len(items)}


FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
MD_DESTINATION = r"(?:<([^<>\n]+)>|((?:\\.|[^\s()\\]|\((?:\\.|[^()\\])*\))+))"
MD_DEFINITION = re.compile(r"^ {0,3}\[([^\]]+)\]:\s*" + MD_DESTINATION)
MD_LINK = re.compile(r"(?<!\\)\[((?:\\.|[^\[\]\\]|\[[^\]]*\])*)\](?:\(\s*" + MD_DESTINATION
                     + r"(?:\s+(?:\"[^\"]*\"|'[^']*'|\([^)]*\)))?\s*\)|\[([^\]]*)\])?")
MD_INLINE_CODE = re.compile(r"(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)")


def markdown_links(path):
    def key(label):
        return " ".join(label.casefold().split())

    with path.open(encoding="utf-8-sig") as data:
        defs = {}
        uses = []
        fence = None
        for number, line in enumerate(data, 1):
            marker = FENCE.match(line)
            if fence is not None:
                if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                    fence = None
                continue
            if marker:
                fence = marker[1]
                continue
            if match := MD_DEFINITION.match(line):
                defs.setdefault(key(match[1]), match[2] or match[3])
                continue
            line = MD_INLINE_CODE.sub(" ", line)
            for match in MD_LINK.finditer(line):
                uses.append((match[2] or match[3], key(match[4] or match[1]), number))
    for raw, label, line in uses:
        if address := raw or defs.get(label):
            yield re.sub(r"\\([!\"#$%&'()*+,./:;<=>?@\[\]\\^_`{|}~-])", r"\1", address), line


def run_checks(root, params):
    findings = []
    size = 0
    if "rules" in params and RULE_ID not in params["rules"]:
        return {"findings": findings}

    def collect(name, links):
        found = set()
        for address, line in links:
            link = link_target(root, name, address)
            if link is None:
                continue
            target, local = link
            if not local or (target, line) in found or (root / target).exists():
                continue
            found.add((target, line))
            finding = {"rule_id": RULE_ID, "severity": "error", "path": name,
                       "message": tr("broken_link", target=target)}
            if line is not None:
                finding["line"] = line
            yield finding

    for name in params["scope_paths"]:
        fmt = extension(name)
        if fmt not in CHECK_FORMAT:
            continue
        try:
            path = checked_file(root, name)
            if fmt in OFFICE:
                with open_office(path) as archive:
                    scoped = list(collect(name, office_links(archive)))
            elif fmt == "pdf":
                pdf_facts(path, Document({}))
                scoped = list(collect(name, pdf_links(path)))
            else:
                scoped = list(collect(name, markdown_links(path)))
        except (DocumentError, *FILE_ERRORS, KeyError):
            continue
        size += sum(wire_size(finding) + 1 for finding in scoped)
        if size > MAX_REPLY:
            raise RequestError("quota_exceeded", tr("check_limit"))
        findings.extend(scoped)
    return {"findings": findings}


def _handle_request(root, request):
    method = request["method"]
    params = request["params"]
    reply = {"id": request["id"]}
    try:
        if method == "handshake":
            if params["protocol_version"] != 1 or set(params.get("required_capabilities", ())) - CAPABILITIES:
                raise RequestError("unsupported_capability", tr("capability"))
            result = {"protocol_version": 1, "capabilities": sorted(CAPABILITIES),
                      "ignored_optional_capabilities": sorted(set(params.get("optional_capabilities", ())) - CAPABILITIES)}
        elif method == "extract_batch":
            result = extract_batch(root, params["files"])
        elif method == "inspect_target":
            result = inspect_target(root, params)
        elif method == "render_preview":
            result = render_preview(root, params)
        elif method == "stage_import":
            result = stage_import(root, params)
        elif method == "run_checks":
            result = run_checks(root, params)
        else:
            raise RequestError("unknown_method", tr("method"))
    except RequestError as error:
        code, message = error.args
        return {**reply, "ok": False, "error": {"code": code, "message": message}}
    return {**reply, "ok": True, "result": result}


def handle_request(root, request):
    locale = request.get("locale", "zh-TW")
    token = LOCALE.set(locale if isinstance(locale, str) else "zh-TW")
    try:
        return _handle_request(root, request)
    finally:
        LOCALE.reset(token)


def main():
    root = Path(sys.argv[1]).resolve()
    for line in sys.stdin:
        print(json_text(handle_request(root, json.loads(line))), flush=True)


if __name__ == "__main__":
    main()
