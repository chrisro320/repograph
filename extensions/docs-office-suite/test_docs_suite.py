import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from bin import docs_suite as suite


REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
SLIDE = "http://schemas.openxmlformats.org/presentationml/2006/main"
DRAW = "http://schemas.openxmlformats.org/drawingml/2006/main"


def rels(*links):
    body = "".join(f'<Relationship Id="{id}" Type="{REL}/{kind}" Target="{target}"{mode}/>'
                   for id, kind, target, mode in links)
    return f'<Relationships xmlns="{PKG}">{body}</Relationships>'


def make_docx(path):
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("word/document.xml", f'<w:document xmlns:w="{WORD}" xmlns:r="{REL}"><w:body>'
                      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>團隊報告</w:t></w:r></w:p>'
                      '<w:p><w:r><w:t>今天的進度</w:t></w:r><w:hyperlink r:id="out"><w:r><w:t> 規格</w:t></w:r>'
                      '</w:hyperlink><w:hyperlink r:id="web"><w:r><w:t> 網頁</w:t></w:r></w:hyperlink></w:p>'
                      '</w:body></w:document>')
        book.writestr("word/_rels/document.xml.rels", rels(
            ("out", "hyperlink", "../missing%20doc.md#s", ' TargetMode="External"'),
            ("web", "hyperlink", "https://example.com/docs", ' TargetMode="External"')))


def make_xlsx(path):
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("xl/workbook.xml", f'<workbook xmlns="{SHEET}" xmlns:r="{REL}"><sheets>'
                      '<sheet name="摘要" sheetId="1" r:id="s1"/><sheet name="原始資料" sheetId="2" r:id="s2"/>'
                      '</sheets></workbook>')
        book.writestr("xl/_rels/workbook.xml.rels", rels(
            ("s1", "worksheet", "/xl/worksheets/report.xml", ""),
            ("s2", "worksheet", "worksheets/data.xml", "")))
        book.writestr("xl/sharedStrings.xml", f'<sst xmlns="{SHEET}"><si><r><t>項</t></r><r><t>目</t></r></si></sst>')
        book.writestr("xl/worksheets/report.xml", f'<worksheet xmlns="{SHEET}"><sheetData>'
                      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>數目</t></is></c></row>'
                      '<row r="3"><c r="C3"><v>12</v></c></row></sheetData></worksheet>')
        book.writestr("xl/worksheets/data.xml", f'<worksheet xmlns="{SHEET}"><sheetData/></worksheet>')


def make_pptx(path):
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("ppt/presentation.xml", f'<p:presentation xmlns:p="{SLIDE}" xmlns:r="{REL}"><p:sldIdLst>'
                      '<p:sldId id="256" r:id="s2"/><p:sldId id="257" r:id="s1"/></p:sldIdLst></p:presentation>')
        book.writestr("ppt/_rels/presentation.xml.rels", rels(
            ("s1", "slide", "slides/slide1.xml", ""), ("s2", "slide", "slides/slide2.xml", "")))
        for index, title in enumerate(("下一步", "現況"), 1):
            book.writestr(f"ppt/slides/slide{index}.xml", f'<p:sld xmlns:p="{SLIDE}" xmlns:a="{DRAW}"><p:cSld><p:spTree>'
                          '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
                          f'<p:txBody><a:p><a:r><a:t>{title}</a:t></a:r></a:p></p:txBody></p:sp>'
                          '</p:spTree></p:cSld></p:sld>')
        book.writestr("ppt/slides/_rels/slide2.xml.rels", rels(
            ("out", "hyperlink", "unknown.xlsx", ' TargetMode="External"')))


class DocsSuiteTest(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.temp = Path(temp)
        self.root = self.temp / "repo"
        self.root.mkdir()
        self.docs = self.root / "docs"
        self.docs.mkdir()

    def extract(self, *names):
        return suite.extract_batch(self.root, [{"path": f"docs/{name}"} for name in names])["items"]

    def test_office_content_sheets_and_slide_order(self):
        make_docx(self.docs / "report.docx")
        make_xlsx(self.docs / "report.xlsx")
        make_pptx(self.docs / "report.pptx")
        word, book, slides = self.extract("report.docx", "report.xlsx", "report.pptx")
        self.assertEqual(word["text_excerpt"], "團隊報告 今天的進度 規格 網頁")
        self.assertEqual(word["facets"]["headings"], ["團隊報告"])
        self.assertEqual(word["refs"], [{"target": "missing doc.md", "kind": "hyperlink"},
                                        {"target": "https://example.com/docs", "kind": "hyperlink"}])
        self.assertEqual(book["text_excerpt"], "項目 數目 12")
        self.assertEqual(book["facets"]["sheets"], [{"name": "摘要", "row_count": 2},
                                                    {"name": "原始資料", "row_count": 0}])
        self.assertEqual(book["facets"]["row_count"], 2)
        blocks = suite.inspect_target(self.root, {"path": "docs/report.xlsx", "mount": "file_detail"})["blocks"]
        self.assertEqual(blocks[-1]["rows"], [["項目", "", "數目"], ["", "", "12"]])
        self.assertEqual(slides["facets"]["slide_titles"], ["現況", "下一步"])
        self.assertEqual(slides["text_excerpt"], "現況 下一步")
        preview = suite.render_preview(self.root, {"path": "docs/report.pptx", "mode": "paged_frames"})
        self.assertEqual(preview["mode"], "table_grid")
        self.assertEqual(preview["rows"], [[1, "現況", "現況"], [2, "下一步", "下一步"]])
        self.assertNotIn("artifact_file", preview)

    def test_bad_encrypted_and_oversize_file_do_not_abort_batch(self):
        (self.docs / "bad.docx").write_bytes(b"broken zip")
        (self.docs / "encrypted.xlsx").write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
        with (self.docs / "large.pptx").open("wb") as data:
            data.truncate(128 * 1024 * 1024 + 1)
        (self.docs / "good.csv").write_text('name,value\n"one,two",42\n', encoding="utf-8")
        bad, encrypted, large, good = self.extract("bad.docx", "encrypted.xlsx", "large.pptx", "good.csv")
        for item, reason in ((bad, "corrupt"), (encrypted, "legacy_office"), (large, "file_too_large")):
            self.assertNotIn("text_excerpt", item)
            self.assertNotIn("refs", item)
            self.assertEqual(item["facets"]["reason"], reason)
        self.assertEqual(good["text_excerpt"], "name value one,two 42")
        self.assertEqual(good["facets"], {"format": "csv", "row_count": 2, "column_count": 2})

    def test_missing_pdf_tools_leave_other_formats_operational(self):
        (self.docs / "book.pdf").write_bytes(b"%PDF-1.7\n")
        (self.docs / "scene.excalidraw").write_text(json.dumps({"type": "excalidraw", "version": 2, "elements": [
            {"type": "text", "text": "路線圖", "link": "./book.pdf"},
            {"type": "text", "text": "已刪除", "isDeleted": True},
        ]}), encoding="utf-8")
        with patch.object(suite, "TOOL_DIR", self.temp):
            pdf, scene = self.extract("book.pdf", "scene.excalidraw")
            preview = suite.render_preview(self.root, {"path": "docs/book.pdf", "mode": "raster_frame"})
        self.assertEqual(pdf["facets"]["reason"], "missing_pdf_tools")
        self.assertNotIn("artifact_file", preview)
        self.assertIn("找不到 pdftoppm", preview["rows"][0][1])
        self.assertEqual(scene["facets"]["element_count"], 1)
        self.assertEqual(scene["text_excerpt"], "路線圖")
        self.assertEqual(scene["refs"], [{"target": "docs/book.pdf", "kind": "hyperlink"}])

    def test_extractor_reason_codes_render_in_request_locale(self):
        (self.docs / "book.pdf").write_bytes(b"%PDF-1.7\n")
        cases = (
            ("en", "Reason not read", "Cannot read PDF: pdfinfo and pdftotext were not found."),
            ("zh-CN", "未读取原因", "找不到 pdfinfo 与 pdftotext，无法读取 PDF。"),
            ("zh-TW", "未讀取原因", "找不到 pdfinfo 與 pdftotext，無法讀取 PDF。"),
        )
        with patch.object(suite, "TOOL_DIR", self.temp):
            for locale, label, reason in cases:
                with self.subTest(locale=locale):
                    extract = {"id": 1, "locale": locale, "method": "extract_batch",
                               "params": {"files": [{"path": "docs/book.pdf"}]}}
                    item = suite.handle_request(self.root, extract)["result"]["items"][0]
                    self.assertEqual(item["facets"]["reason"], "missing_pdf_tools")
                    panel = {"id": 2, "locale": locale, "method": "inspect_target",
                             "params": {"path": "docs/book.pdf"}}
                    entries = suite.handle_request(self.root, panel)["result"]["blocks"][0]["entries"]
                    self.assertIn([label, reason], entries)
                    preview = {"id": 3, "locale": locale, "method": "render_preview",
                               "params": {"path": "docs/book.pdf", "mode": "table_grid"}}
                    self.assertIn([label, reason], suite.handle_request(self.root, preview)["result"]["rows"])
            old_reason = "舊版無法讀取原因"
            with patch.object(suite, "read_document", return_value=(suite.Document({"reason": old_reason}), [])):
                panel = {"id": 4, "locale": "en", "method": "inspect_target", "params": {"path": "old.pdf"}}
                entries = suite.handle_request(self.root, panel)["result"]["blocks"][0]["entries"]
                self.assertIn(["Reason not read", old_reason], entries)

    def test_link_check_resolves_relative_paths_and_locations(self):
        make_docx(self.docs / "report.docx")
        make_pptx(self.docs / "report.pptx")
        (self.docs / "a b.md").touch()
        (self.docs / "notes.md").write_text(
            '[存在](a%20b.md?view=1#s) [內部](#s) [外部](https://example.org/bad)\n'
            '[缺少][name] [括號](missing(1).md) [專案外](../../outside)\n'
            '[name]: <./absent file.md> "標題"\n'
            '```md\n[略過](sample.md)\n```\n`[略過](example.md)`\n', encoding="utf-8")
        names = ["docs/notes.md", "docs/report.docx", "docs/report.pptx"]
        findings = suite.run_checks(self.root, {"scope_paths": names})["findings"]
        self.assertEqual([(f["path"], f.get("line"), f["message"]) for f in findings], [
            ("docs/notes.md", 2, "找不到相對連結所指向的檔案：docs/absent file.md。"),
            ("docs/notes.md", 2, "找不到相對連結所指向的檔案：docs/missing(1).md。"),
            ("docs/report.docx", None, "找不到相對連結所指向的檔案：missing doc.md。"),
            ("docs/report.pptx", None, "找不到相對連結所指向的檔案：docs/unknown.xlsx。"),
        ])

    def import_request(self):
        stage = self.temp / "stage"
        stage.mkdir()
        source = self.temp / "incoming"
        source.mkdir()
        params = {"source_ref": str(source), "dest_prefix": "docs/reports", "stage_dir": str(stage),
                  "source": {"kind": "worktree_file"}}
        return source, stage, {"id": 2, "method": "stage_import", "params": params}

    def test_import_stages_visible_regular_files_by_relative_path(self):
        source, stage, request = self.import_request()
        (source / "a").mkdir()
        (source / ".hidden-dir").mkdir()
        (source / ".hidden-dir" / "note.txt").write_bytes(b"hidden in directory")
        (source / ".hidden").write_bytes(b"hidden file")
        (source / "a" / "file").write_bytes(b"\xff")
        (source / "a.cfg").write_bytes(b"\xff")
        (source / "report.data").write_bytes(b"distinct")
        (source / "symlink").symlink_to(source / "report.data")
        (source / "dirlink").symlink_to(source / "a", target_is_directory=True)
        os.mkfifo(source / "pipe")
        existing = self.docs / "reports" / "report.data"
        existing.parent.mkdir()
        existing.write_bytes(b"project file")

        reply = suite.handle_request(self.root, request)
        result = reply["result"]
        self.assertEqual(result["dedup_skipped"], 1)
        self.assertEqual([(item["derived_from"], item["dest_path"]) for item in result["staged_items"]],
                         [("a.cfg", "docs/reports/a.cfg"), ("report.data", "docs/reports/report.data")])
        for item in result["staged_items"]:
            staged = Path(item["staged_file"])
            self.assertTrue(staged.is_absolute() and staged.is_relative_to(stage))
            self.assertEqual(staged.read_bytes(), (source / item["derived_from"]).read_bytes())
        self.assertEqual(existing.read_bytes(), b"project file")
        self.assertFalse((existing.parent / "a.cfg").exists())

    def test_import_rejects_empty_source_and_non_directory(self):
        source, stage, request = self.import_request()
        (source / ".hidden").write_bytes(b"hidden file")
        self.assertEqual(suite.handle_request(self.root, request), {
            "id": 2, "ok": False,
            "error": {"code": "invalid_source", "message": "來源資料夾沒有可匯入的檔案"},
        })
        request["params"]["source_ref"] = str(source / ".hidden")
        self.assertEqual(suite.handle_request(self.root, request)["error"]["code"], "invalid_source")
        self.assertEqual(list(stage.iterdir()), [])

    def test_import_quotas_count_duplicates_before_staging(self):
        source, stage, request = self.import_request()
        (source / "a").write_bytes(b"data")
        (source / "b").write_bytes(b"data")
        for limit, value in (("MAX_IMPORT_FILES", 1), ("MAX_IMPORT_BYTES", 7)):
            with self.subTest(limit=limit), patch.object(suite, limit, value):
                self.assertEqual(suite.handle_request(self.root, request)["error"]["code"], "quota_exceeded")
        self.assertEqual(list(stage.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
