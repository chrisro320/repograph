#!/usr/bin/env python3
import csv
import json
import os
import posixpath
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
import zlib
from dataclasses import dataclass, field
from itertools import islice
from pathlib import Path
from urllib.parse import unquote, urlsplit


PLUGIN_ID = "docs-office-suite"
PANEL_TITLE = "文件頁數、大綱與資料表摘要"
RULE_ID = "docs/broken-relative-link"
FORMAT = {"pdf", "xlsx", "pptx", "docx", "excalidraw", "csv"}
OFFICE = {"xlsx", "pptx", "docx"}
ROOT_PART = {"xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml", "docx": "word/document.xml"}
CHECK_FORMAT = {"md", "docx", "pptx", "pdf"}
TOOL_DIR = Path("/usr/bin")
CAPABILITIES = {"worktree_file", "stage_write"}
MAX_FILE_MB = 128
MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024
MAX_REPLY = 4 * 1024 * 1024 - 1024
EXCERPT_SIZE = 65536
SUMMARY_ITEMS = 24
TABLE_ROWS = 5
TABLE_COLUMNS = 12
MISSING = "無法讀取文件。"
CORRUPT = "文件已毀損或格式不正確。"
ENCRYPTED = "文件已加密，未讀取內容。"
TOO_LARGE = f"文件超過 {MAX_FILE_MB} MiB 上限。"
FILE_ERRORS = (OSError, ValueError, ET.ParseError, csv.Error, zipfile.BadZipFile, zlib.error, NotImplementedError)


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
        raise DocumentError(MISSING)
    if path.stat().st_size > MAX_FILE_BYTES:
        raise DocumentError(TOO_LARGE)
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
            raise DocumentError("文件已加密或屬於舊版 Office 格式，未讀取內容。")
    archive = zipfile.ZipFile(path)
    entries = archive.infolist()
    if any(entry.flag_bits & 1 for entry in entries):
        archive.close()
        raise DocumentError(ENCRYPTED)
    if sum(entry.file_size for entry in entries) > MAX_FILE_BYTES:
        archive.close()
        raise DocumentError(f"文件解壓後超過 {MAX_FILE_MB} MiB 上限。")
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
    return [f"第 {index} 欄" for index in range(1, count + 1)]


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
        raise DocumentError("PDF 處理逾時。") from error
    if run.returncode:
        raise DocumentError(ENCRYPTED if b"password" in run.stderr.lower() else CORRUPT)
    return run.stdout


def pdf_facts(path, doc):
    metadata = pdf_tool("pdfinfo", path)
    if metadata is None:
        return
    fields = dict(line.split(":", 1) for line in metadata.decode("utf-8", "replace").splitlines() if ":" in line)
    if fields.get("Encrypted", "").strip().startswith("yes"):
        raise DocumentError(ENCRYPTED)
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
        doc.facets["reason"] = "找不到 pdfinfo 與 pdftotext，無法讀取 PDF。"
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
        doc.tables.append(("資料列", rows))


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
            raise DocumentError("不支援這種文件格式。")
    except DocumentError as error:
        return Document({"format": fmt, "reason": str(error)}), []
    except (*FILE_ERRORS, KeyError):
        return Document({"format": fmt, "reason": CORRUPT}), []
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
    labels = {"format": "格式", "title": "標題", "reason": "未讀取原因", "page_count": "頁數",
              "slide_count": "投影片數", "sheet_count": "工作表數", "row_count": "列數",
              "column_count": "欄數", "has_text_layer": "可檢索文字層", "element_count": "元素數", "version": "版本"}
    entries = [[label, "是" if value is True else "否" if value is False else str(value)]
               for key, label in labels.items() if (value := doc.facets.get(key)) is not None]
    blocks = [{"kind": "kv", "label": "基本屬性", "entries": entries}]
    if doc.outline:
        blocks.append({"kind": "tree", "label": "大綱與標題", "entries": doc.outline})
    if sheets := doc.facets.get("sheets"):
        blocks.append({"kind": "table", "label": "工作表", "columns": ["名稱", "列數"],
                       "rows": [[sheet["name"], sheet["row_count"]] for sheet in sheets]})
    blocks.extend(panel_table(label, rows) for label, rows in doc.tables)
    return {"plugin_id": PLUGIN_ID, "mount": params["mount"], "title": PANEL_TITLE, "blocks": blocks}


def staging_root(root, params):
    stage = Path(params["stage_dir"]).resolve()
    if not stage.is_dir() or stage.is_relative_to(root):
        raise RequestError("invalid_stage", "請提供專案之外的主程式暫存目錄。")
    return stage


def render_preview(root, params):
    name = params["path"]
    fmt = extension(name)
    mode = params["mode"]
    result = {"path": name, "mode": mode}
    if fmt not in {"pdf", "pptx", "excalidraw"}:
        raise RequestError("unsupported_format", "不支援預覽這種文件格式。")
    if fmt != "pdf" or mode == "table_grid":
        doc, _ = read_document(root, name, inspect=True)
        columns = {"pptx": ["投影片", "標題", "文字"], "excalidraw": ["元素", "文字"]}
        data = {"columns": columns.get(fmt, ["屬性", "值"]), "rows": doc.rows}
        if fmt == "pdf" or "reason" in doc.facets:
            data = {"columns": ["屬性", "值"], "rows": [["頁數", doc.facets["page_count"]]] if "page_count" in doc.facets else []}
            if reason := doc.facets.get("reason"):
                data["rows"].append(["未讀取原因", reason])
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
            raise RequestError("invalid_page", "請選擇有效頁碼。")
        width, height = (params.get(key, 1024) for key in ("width", "height"))
        if any(type(side) is not int or not 64 <= side <= 4096 for side in (width, height)):
            raise RequestError("invalid_size", "預覽寬高必須介於 64 到 4096 像素。")
        if not (TOOL_DIR / "pdftoppm").is_file():
            result.update(mode="table_grid", columns=["屬性", "值"], rows=[["未產生圖片", "找不到 pdftoppm，請安裝 Poppler。"]])
        else:
            stage = staging_root(root, params)
            with tempfile.NamedTemporaryFile(dir=stage, prefix=f"page-{page}-", suffix=".png", delete=False) as data:
                frame = Path(data.name)
            try:
                pdf_tool("pdftoppm", path, "-f", str(page), "-l", str(page), "-singlefile", "-png",
                         "-scale-to-x", str(width), "-scale-to-y", str(height), suffix=(frame.with_suffix(""),))
                with frame.open("rb") as data:
                    header = data.read(24)
                if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
                    raise DocumentError("無法產生這一頁的預覽。")
                width, height = struct.unpack(">II", header[16:24])
            except (DocumentError, OSError):
                frame.unlink()
                raise
            result.update(artifact_file=frame.name, mime="image/png", width=width, height=height)
        if count:
            result["page_count"] = count
    except DocumentError as error:
        result.update(mode="table_grid", columns=["屬性", "值"], rows=[["未讀取原因", str(error)]])
    except (*FILE_ERRORS, KeyError):
        result.update(mode="table_grid", columns=["屬性", "值"], rows=[["未讀取原因", CORRUPT]])
    return result


def directory_files(source):
    for directory, dirs, names in os.walk(source):
        dirs.sort()
        for name in sorted(names):
            path = Path(directory) / name
            if not path.is_symlink() and path.is_file():
                yield path.relative_to(source).as_posix(), lambda path=path: path.open("rb")


def zip_files(archive):
    for entry in sorted(archive.infolist(), key=lambda item: item.filename):
        mode = (entry.external_attr >> 16) & 0o170000
        if not entry.is_dir() and mode in (0, 0o100000):
            yield entry.filename, lambda entry=entry: archive.open(entry)


def same_contents(left, right):
    while True:
        chunk = left.read(65536)
        if chunk != right.read(65536):
            return False
        if not chunk:
            return True


def stage_import(root, params):
    stage = staging_root(root, params)
    source = Path(params["source_ref"]).resolve()
    prefix = params["dest_prefix"]
    if inside(root, prefix) is None:
        raise RequestError("invalid_source", "匯入目的地須為專案內的相對路徑。")
    if stage.is_relative_to(source) or source.is_relative_to(stage):
        raise RequestError("invalid_source", "來源與暫存目錄不得互相包含。")
    items = []
    operations = []
    seen = {}
    skipped = 0
    size = 0
    session = Path(tempfile.mkdtemp(dir=stage, prefix="import-"))

    def copy_files(files):
        nonlocal skipped, size
        for name, open_file in files:
            if extension(name) not in FORMAT:
                continue
            dest = f"{prefix}/{name}"
            if not normal_relative(name) or (target := inside(root, dest)) is None:
                raise RequestError("invalid_source", "文件名稱超出可匯入的路徑範圍。")
            existing = seen.get(dest)
            if existing is None and os.path.lexists(target):
                existing = target
            if existing is not None:
                if existing.is_file():
                    with open_file() as incoming, existing.open("rb") as current:
                        if same_contents(incoming, current):
                            skipped += 1
                            continue
                raise RequestError("destination_conflict", f"匯入路徑與既有項目衝突：{dest}。")
            relative = Path(name)
            staged = session / relative
            staged.parent.mkdir(parents=True, exist_ok=True)
            lineage = f"{source.name}/{name}"
            item = {"dest_path": dest, "staged_file": str(staged), "derived_from": lineage, "category_hint": None}
            operation = {"op": "create", "target_path": dest, "expected_from_sha": None,
                         "staged_file": str(staged), "derived_from": lineage, "sidecars": []}
            size += wire_size(item) + wire_size(operation) + 2
            if size > MAX_REPLY:
                raise RequestError("quota_exceeded", "匯入清單過大，請分批處理。")
            with open_file() as data, staged.open("xb") as out:
                shutil.copyfileobj(data, out)
            seen[dest] = staged
            items.append(item)
            operations.append(operation)

    try:
        if source.is_dir():
            copy_files(directory_files(source))
        elif source.is_file():
            with zipfile.ZipFile(source) as archive:
                copy_files(zip_files(archive))
        else:
            raise RequestError("invalid_source", "請指定可讀取的資料夾或 ZIP 檔案。")
        summary = f"暫存 {len(items)} 份文件，略過 {skipped} 個重複目的地。"
    except RequestError:
        shutil.rmtree(session)
        raise
    except (*FILE_ERRORS, RuntimeError) as error:
        shutil.rmtree(session)
        raise RequestError("invalid_source", "無法讀取來源或暫存匯入文件。") from error
    if not items:
        session.rmdir()
    plan = {"plan_id": session.name, "producer_plugin_id": PLUGIN_ID, "summary": summary,
            "read_only_blocked": params.get("read_only", False), "operations": operations}
    return {"plugin_id": PLUGIN_ID, "plan": plan, "staged_items": items, "dedup_skipped": skipped}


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
                       "message": f"找不到相對連結所指向的檔案：{target}。"}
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
            raise RequestError("quota_exceeded", "健檢結果過多，請分批檢查。")
        findings.extend(scoped)
    return {"findings": findings}


def handle_request(root, request):
    method = request["method"]
    params = request["params"]
    reply = {"id": request["id"]}
    try:
        if method == "handshake":
            if params["protocol_version"] != 1 or set(params.get("required_capabilities", ())) - CAPABILITIES:
                raise RequestError("unsupported_capability", "不支援握手要求的能力。")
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
            raise RequestError("unknown_method", "不支援這個外掛方法。")
    except RequestError as error:
        code, message = error.args
        return {**reply, "ok": False, "error": {"code": code, "message": message}}
    return {**reply, "ok": True, "result": result}


def main():
    root = Path(sys.argv[1]).resolve()
    for line in sys.stdin:
        print(json_text(handle_request(root, json.loads(line))), flush=True)


if __name__ == "__main__":
    main()
