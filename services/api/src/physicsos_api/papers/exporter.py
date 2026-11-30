from __future__ import annotations

import io
import shutil
import subprocess
import zipfile
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape


def render_paper_markdown(title: str, document: dict[str, Any], *, include_answers: bool) -> str:
    lines = [f"# {title}", ""]
    subtitle = document.get("subtitle") or ""
    if subtitle:
        lines.extend([str(subtitle), ""])
    sections = document.get("sections") or []
    if not sections and document.get("questions"):
        sections = [{"title": "试题", "questions": document["questions"]}]
    for sec in sections:
        if not isinstance(sec, dict):
            continue
        lines.extend([f"## {sec.get('title') or '试题'}", ""])
        for q in sec.get("questions") or []:
            if not isinstance(q, dict):
                continue
            no = q.get("questionNo") or q.get("no") or ""
            score = q.get("score")
            score_tag = f"（{score}分）" if score is not None else ""
            stem = str(q.get("stem") or "").strip()
            lines.append(f"{no}. {score_tag}{stem}")
            for opt in q.get("options") or []:
                lines.append(f"   - {opt}")
            if include_answers:
                ans = q.get("answer")
                if isinstance(ans, dict):
                    lines.append(f"   **参考答案**：{ans.get('result') or ''}")
                    for st in ans.get("steps") or []:
                        lines.append(f"   - {st}")
                elif ans:
                    lines.append(f"   **参考答案**：{ans}")
            lines.append("")
    return "\n".join(lines).strip() + "\n"


def build_minimal_docx(markdown_text: str) -> bytes:
    """Build a valid OOXML .docx archive containing the paper paragraphs."""
    paras = []
    for raw_line in markdown_text.splitlines():
        text = xml_escape(raw_line)
        paras.append(f'<w:p><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>')
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{''.join(paras)}<w:sectPr/></w:body></w:document>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        "</Types>"
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        zf.writestr("_rels/.rels", rels_xml.encode("utf-8"))
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))
    return buf.getvalue()


def build_minimal_pdf(title: str, markdown_text: str) -> bytes:
    """Build a valid PDF 1.4 document with ASCII-safe header and line preview."""
    safe_lines = []
    for raw in [title, *markdown_text.splitlines()[:40]]:
        cleaned = raw.encode("ascii", errors="replace").decode("ascii")
        cleaned = cleaned.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        safe_lines.append(cleaned[:95])
    stream_cmds = ["BT", "/F1 11 Tf", "50 760 Td", "15 TL"]
    for idx, line in enumerate(safe_lines):
        if idx == 0:
            stream_cmds.append(f"({line}) Tj")
        else:
            stream_cmds.append(f"T* ({line}) Tj")
    stream_cmds.append("ET")
    stream_bytes = "\n".join(stream_cmds).encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        ),
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        (f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n").encode(
            "ascii"
        )
    )
    return bytes(out)


def export_paper_bundle(
    export_dir: Path,
    job_id: str,
    title: str,
    document: dict[str, Any],
) -> dict[str, str]:
    """Export Markdown, DOCX, and PDF variants (pandoc/soffice or deterministic builders)."""
    job_dir = export_dir / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    paper_md = render_paper_markdown(title, document, include_answers=False)
    answer_md = render_paper_markdown(f"{title}（答案与解析）", document, include_answers=True)

    (job_dir / "paper.md").write_text(paper_md, encoding="utf-8")
    (job_dir / "answer.md").write_text(answer_md, encoding="utf-8")

    pandoc = shutil.which("pandoc")
    soffice = shutil.which("soffice")

    for stem, md_text in (("paper", paper_md), ("answer", answer_md)):
        md_path = job_dir / f"{stem}.md"
        docx_path = job_dir / f"{stem}.docx"
        pdf_path = job_dir / f"{stem}.pdf"
        if pandoc:
            res = subprocess.run(
                [pandoc, str(md_path), "-o", str(docx_path)],
                check=False,
                capture_output=True,
                timeout=30,
            )
            if res.returncode != 0 or not docx_path.exists():
                docx_path.write_bytes(build_minimal_docx(md_text))
        else:
            docx_path.write_bytes(build_minimal_docx(md_text))

        if soffice and docx_path.exists():
            res = subprocess.run(
                [soffice, "--headless", "--convert-to", "pdf", "--outdir", str(job_dir), str(docx_path)],
                check=False,
                capture_output=True,
                timeout=45,
            )
            if res.returncode != 0 or not pdf_path.exists():
                pdf_path.write_bytes(build_minimal_pdf(title, md_text))
        else:
            pdf_path.write_bytes(build_minimal_pdf(title, md_text))

    return {
        "paperMd": "paper.md",
        "answerMd": "answer.md",
        "paperDocx": "paper.docx",
        "answerDocx": "answer.docx",
        "paperPdf": "paper.pdf",
        "answerPdf": "answer.pdf",
    }
