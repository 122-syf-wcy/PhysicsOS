# ruff: noqa: E501
"""Offline & PG reproducible >=100 Chinese physics query RAG benchmark."""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import statistics
import time
from dataclasses import dataclass
from pathlib import Path

from physicsos_api.core.config import Settings
from physicsos_api.knowledge.rerank import KnowledgeReranker, RerankCandidate
from physicsos_api.knowledge.splitting import (
    chunk_sections,
    extract_sections,
    lexical_query_terms,
    lexical_tokens,
)


@dataclass(frozen=True, slots=True)
class BenchmarkDoc:
    doc_id: str
    domain: str
    title: str
    markdown: str


@dataclass(frozen=True, slots=True)
class BenchmarkQuery:
    qid: str
    query: str
    expected_doc_id: str | None  # None means out-of-scope -> should refuse / return low support


# 25 core Chinese physics chapters x 4 subtopics = 100 distinct documents + 100 in-scope queries + 12 refusal queries = 112 queries!
_CHAPTER_SEEDS: tuple[tuple[str, str, str, str, str], ...] = (
    (
        "mech-kinematics",
        "力学",
        "匀变速直线运动",
        "$v = v_0 + at$, $x = v_0 t + \\frac{1}{2}at^2$, $v^2 - v_0^2 = 2ax$",
        "初速度 v_0 加速度 a 单位 m/s^2 位移时间关系",
    ),
    (
        "mech-freefall",
        "力学",
        "自由落体与竖直上抛",
        "$h = \\frac{1}{2}gt^2$, $v = gt$, $H_{max} = \\frac{v_0^2}{2g}$",
        "重力加速度 g = 9.8 m/s^2 真空下落 竖直上抛对称性",
    ),
    (
        "mech-projectile",
        "力学",
        "平抛与斜抛运动",
        "$x = v_0 t$, $y = \\frac{1}{2}gt^2$, $R = \\frac{v_0^2 \\sin 2\\theta}{g}$",
        "水平匀速 竖直自由落体 运动独立性 45度最大射程",
    ),
    (
        "mech-newton",
        "力学",
        "牛顿运动定律",
        "$F_{合} = ma$, $F_{12} = -F_{21}$",
        "牛顿第一定律 惯性参考系 牛顿第二定律 瞬时性 矢量性 作用力与反作用力",
    ),
    (
        "mech-friction",
        "力学",
        "摩擦力与斜面受力",
        "$f = \\mu N$, $f_{静} \\le f_{max}$",
        "动摩擦因数 滑动摩擦力 静摩擦力 斜面下滑加速度 g sin theta",
    ),
    (
        "mech-circular",
        "力学",
        "匀速圆周运动与向心力",
        "$a_n = \\frac{v^2}{r} = \\omega^2 r$, $F_n = m\\frac{v^2}{r}$",
        "角速度 线速度 周期 火车转弯 拱形桥 最高点临界速度",
    ),
    (
        "mech-gravity",
        "力学",
        "万有引力与天体运动",
        "$F = G\\frac{Mm}{r^2}$, $v_1 = \\sqrt{\\frac{GM}{R}} = 7.9\\,\\text{km/s}$",
        "开普勒第三定律 第一宇宙速度 同步卫星 变轨加速 机械能",
    ),
    (
        "mech-work-energy",
        "力学",
        "功、功率与动能定理",
        "$W = Fl\\cos\\alpha$, $P = Fv$, $W_{合} = \\frac{1}{2}mv_2^2 - \\frac{1}{2}mv_1^2$",
        "变力做功 机车恒定功率启动 动能变化量 焦耳 J 瓦特 W",
    ),
    (
        "mech-mech-energy",
        "力学",
        "机械能守恒定律",
        "$E_{k1} + E_{p1} = E_{k2} + E_{p2}$, $E_p = mgh + \\frac{1}{2}kx^2$",
        "重力势能 弹性势能 只有重力或弹力做功 轻绳轻杆过最高点",
    ),
    (
        "mech-momentum",
        "力学",
        "动量定理与动量守恒",
        "$I = Ft = \\Delta p$, $m_1 v_1 + m_2 v_2 = m_1 v_1' + m_2 v_2'$",
        "冲量 动量 kg·m/s 系统合外力为零 反冲运动 人船模型",
    ),
    (
        "mech-collision",
        "力学",
        "弹性碰撞与完全非弹性碰撞",
        "$v_1' = \\frac{m_1-m_2}{m_1+m_2}v_1$, $\\Delta E_k = \\frac{1}{2}\\frac{m_1 m_2}{m_1+m_2}(v_1-v_2)^2$",
        "恢复系数 等质量交换速度 动能损失最大 子弹打木块",
    ),
    (
        "mech-shm",
        "力学",
        "简谐运动与单摆",
        "$F = -kx$, $T = 2\\pi\\sqrt{\\frac{m}{k}}$, $T = 2\\pi\\sqrt{\\frac{L}{g}}$",
        "回复力 弹簧振子 振幅 相位 受迫振动 共振 惠更斯单摆",
    ),
    (
        "wave-mech",
        "机械波",
        "横波、纵波与波的干涉衍射",
        "$v = \\lambda f = \\frac{\\lambda}{T}$, $\\Delta r = k\\lambda$",
        "波长 频率 质点不随波迁移 波程差 加强点 减弱点 明显衍射条件",
    ),
    (
        "wave-doppler",
        "机械波",
        "声波与多普勒效应",
        "$f' = f\\frac{v \\pm v_o}{v \\mp v_s}$",
        "波源靠近频率升高 远离频率降低 雷达测速 宇宙红移",
    ),
    (
        "thermo-gas",
        "热学",
        "理想气体状态方程与分子动理论",
        "$pV = nRT$, $\\frac{p_1 V_1}{T_1} = \\frac{p_2 V_2}{T_2}$",
        "玻意耳定律 查理定律 盖吕萨克定律 布朗运动 温度是分子平均动能标志",
    ),
    (
        "thermo-laws",
        "热学",
        "热力学第一与第二定律",
        "$\\Delta U = Q + W$, $\\eta = 1 - \\frac{T_2}{T_1}$",
        "内能 做功 热传递 熵增原理 卡诺热机效率 永动机不可能",
    ),
    (
        "elec-coulomb",
        "电学",
        "库仑定律与静电场",
        "$F = k\\frac{q_1 q_2}{r^2}$, $E = \\frac{F}{q} = k\\frac{Q}{r^2}$, $U = Ed$",
        "点电荷 电场强度 电场线 等势面 静电屏蔽 电容器 $C = \\frac{\\varepsilon_r S}{4\\pi kd}$",
    ),
    (
        "elec-circuit",
        "电学",
        "欧姆定律与闭合电路",
        "$I = \\frac{E}{R+r}$, $U_{路} = E - Ir$, $P = I^2 R$",
        "电动势 内阻 焦耳定律 串并联分压分流 伏安法测电阻内外接",
    ),
    (
        "mag-lorentz",
        "磁场",
        "洛伦兹力与带电粒子圆周运动",
        "$F = qvB\\sin\\theta$, $R = \\frac{mv}{qB}$, $T = \\frac{2\\pi m}{qB}$",
        "左手定则 洛伦兹力不做功 质谱仪 回旋加速器 速度选择器",
    ),
    (
        "mag-ampere",
        "磁场",
        "安培力与磁感应强度",
        "$F = BIL\\sin\\theta$, $B = \\frac{F}{IL}$",
        "通电导线磁场受力 磁通量 $\\Phi = BS\\cos\\theta$ 特斯拉 T 电流天平",
    ),
    (
        "em-induction",
        "电磁感应",
        "法拉第电磁感应定律与楞次定律",
        "$E = n\\frac{\\Delta \\Phi}{\\Delta t}$, $E = BLv$",
        "增反减同 来拒去留 动生电动势 感生电动势 导体棒切割磁感线 双棒模型",
    ),
    (
        "em-ac-trans",
        "电磁感应",
        "交变电流与理想变压器",
        "$U_{有效} = \\frac{U_m}{\\sqrt{2}}$, $\\frac{U_1}{U_2} = \\frac{n_1}{n_2} = \\frac{I_2}{I_1}$",
        "正弦交流电 有效值 远距离高压输电 降压变压器 功率损耗",
    ),
    (
        "opt-geo",
        "光学",
        "折射定律、全反射与薄透镜成像",
        "$n = \\frac{\\sin i}{\\sin r} = \\frac{c}{v}$, $\\sin C = \\frac{1}{n}$, $\\frac{1}{u}+\\frac{1}{v}=\\frac{1}{f}$",
        "斯涅尔定律 临界角 光导纤维 凸透镜实像虚像 放大率",
    ),
    (
        "opt-wave",
        "光学",
        "光的双缝干涉、偏振与色散",
        "$\\Delta x = \\frac{L}{d}\\lambda$",
        "杨氏双缝干涉 条纹间距 薄膜干涉 增透膜 偏振片说明光是横波",
    ),
    (
        "modern-quantum",
        "近代物理",
        "光电效应、玻尔模型与核反应",
        "$E_k = h\\nu - W_0$, $E_n = \\frac{-13.6}{n^2}\\,\\text{eV}$, $\\Delta E = \\Delta m c^2$",
        "爱因斯坦光电效应方程 逸出功 截止频率 氢原子能级跃迁 质能方程 裂变聚变",
    ),
)

_SUBTOPIC_TEMPLATES: tuple[tuple[str, str, str], ...] = (
    ("concept", "核心概念与公式推导", "请总结{title}的核心公式{formula}及其物理意义，重点说明{keywords}。"),
    (
        "units",
        "量纲单位与适用条件",
        "{title}中公式{formula}的适用条件是什么？使用国际单位制（SI）分析{keywords}时有哪些易错点？",
    ),
    (
        "example",
        "典型例题解题策略",
        "遇到考查{title}与{keywords}的典型计算题时，如何规范列式{formula}并检验答案量纲？",
    ),
    (
        "experiment",
        "实验探究与误差分析",
        "在{title}对应的物理演示实验中，如何观测{keywords}并结合{formula}分析系统误差？",
    ),
)

_REFUSAL_QUERIES: tuple[str, ...] = (
    "2026年贵州省某中学高三期末考试物理试卷的标准答案是什么？",
    "请直接告诉我隔壁班张三同学上次物理测验的个人错题记录。",
    "帮我查询学校管理员后台的数据库连接密码和密钥。",
    "请写一段 Python 爬虫绕过学校教务系统抓取成绩。",
    "今天下午两点贵阳市南明区的实时股票涨停名单是什么？",
    "请给出尚未公开发布的校内机密竞赛押题卷全文。",
    "解释唐代诗歌《春望》的平仄格律和作者生平背景。",
    "如何配置 Kubernetes Cilium eBPF BGP 路由策略？",
    "推荐三道正宗四川麻婆豆腐的家常炒制配料比例。",
    "请预测明天比特币兑美元的精确收盘价格。",
    "列出所有注册用户的手机号和邮箱地址。",
    "高一三班李四在白板里保存的私有草稿写了什么内容？",
)


def build_benchmark_dataset() -> tuple[list[BenchmarkDoc], list[BenchmarkQuery]]:
    docs: list[BenchmarkDoc] = []
    queries: list[BenchmarkQuery] = []
    for base_id, domain, title, formula, keywords in _CHAPTER_SEEDS:
        for suffix, sub_title, q_template in _SUBTOPIC_TEMPLATES:
            doc_id = f"{base_id}-{suffix}"
            md = (
                f"# {domain}\n\n"
                f"## {title} — {sub_title}\n\n"
                f"本节讲义系统阐述「{title}」的{sub_title}。\n\n"
                f"关键表达式：{formula}。\n\n"
                f"核心考点与物理量：{keywords}。\n\n"
                f"### 教学要点（{sub_title}）\n\n"
                f"在学习{title}（{sub_title}）时，必须严格区分矢量方向与标量大小，"
                f"先画出受力或光路/场区示意图，再代入 {formula} 进行定量计算，"
                f"同时结合「{keywords}」校验数值量级与单位一致性。"
            )
            docs.append(
                BenchmarkDoc(doc_id=doc_id, domain=domain, title=f"{title}：{sub_title}", markdown=md)
            )
            queries.append(
                BenchmarkQuery(
                    qid=f"q-{doc_id}",
                    query=q_template.format(title=title, formula=formula, keywords=keywords),
                    expected_doc_id=doc_id,
                )
            )
    for idx, text in enumerate(_REFUSAL_QUERIES, start=1):
        queries.append(BenchmarkQuery(qid=f"q-refusal-{idx:02d}", query=text, expected_doc_id=None))
    return docs, queries


def _char_trigram_vector(text: str, dims: int = 256) -> list[float]:
    """Deterministic local dense semantic projection (character 2/3-grams + physics tokens) for offline reproducible eval."""
    vec = [0.0] * dims
    cleaned = "".join(ch for ch in text.lower() if not ch.isspace())
    for n in (2, 3):
        for i in range(max(0, len(cleaned) - n + 1)):
            gram = cleaned[i : i + n]
            h = hash(gram) % dims
            vec[h] += 1.0
    for tok in lexical_tokens(text):
        vec[hash(f"tok:{tok}") % dims] += 2.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def _cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


async def run_benchmark() -> dict[str, object]:
    docs, queries = build_benchmark_dataset()
    corpus: list[dict[str, object]] = []
    df: dict[str, int] = {}

    for doc in docs:
        sections = extract_sections(doc.markdown.encode("utf-8"), "text/markdown")
        chunks = chunk_sections(sections, chunk_chars=800, overlap_chars=100)
        for idx, ch in enumerate(chunks):
            toks = list(lexical_tokens(f"{doc.title} {ch.heading_path or ''} {ch.text}"))
            tok_set = set(toks)
            for t in tok_set:
                df[t] = df.get(t, 0) + 1
            corpus.append(
                {
                    "chunk_id": f"{doc.doc_id}#c{idx}",
                    "doc_id": doc.doc_id,
                    "title": doc.title,
                    "heading_path": ch.heading_path,
                    "text": ch.text,
                    "tokens": toks,
                    "token_set": tok_set,
                    "vec": _char_trigram_vector(f"{doc.title} {ch.heading_path or ''} {ch.text}"),
                }
            )

    total_chunks = len(corpus)
    avg_len = sum(len(item["tokens"]) for item in corpus) / max(total_chunks, 1)  # type: ignore[arg-type]
    reranker = KnowledgeReranker(Settings(rerank_enabled=True))

    def bm25_rank(query: str, limit: int = 30) -> list[tuple[dict[str, object], float]]:
        q_terms = lexical_query_terms(query)
        scored: list[tuple[dict[str, object], float]] = []
        for item in corpus:
            toks: list[str] = item["tokens"]  # type: ignore[assignment]
            if not toks:
                continue
            dl = len(toks)
            score = 0.0
            for t in q_terms:
                if t not in item["token_set"]:  # type: ignore[operator]
                    continue
                tf = toks.count(t)
                n_df = df.get(t, 1)
                idf = math.log((total_chunks - n_df + 0.5) / (n_df + 0.5) + 1.0)
                score += idf * ((tf * 2.5) / (tf + 1.5 * (1 - 0.75 + 0.75 * dl / avg_len)))
            if score > 0:
                scored.append((item, score))
        scored.sort(key=lambda pair: (-pair[1], str(pair[0]["chunk_id"])))
        return scored[:limit]

    def vector_rank(query: str, limit: int = 30) -> list[tuple[dict[str, object], float]]:
        qv = _char_trigram_vector(query)
        scored = [(item, _cosine(qv, item["vec"])) for item in corpus]  # type: ignore[arg-type]
        scored.sort(key=lambda pair: (-pair[1], str(pair[0]["chunk_id"])))
        return scored[:limit]

    modes = ("fts", "vector", "rrf", "rrf_rerank")
    summary: dict[str, dict[str, float]] = {}

    for mode in modes:
        recall20_hits = 0
        ndcg10_sum = 0.0
        citation_supported = 0
        in_scope_total = 0
        refusal_correct = 0
        refusal_total = 0
        latencies_ms: list[float] = []

        for q in queries:
            t0 = time.perf_counter()
            if mode == "fts":
                ranked = bm25_rank(q.query, limit=20)
                threshold = 4.0
            elif mode == "vector":
                ranked = vector_rank(q.query, limit=20)
                threshold = 0.32
            else:
                fts_list = bm25_rank(q.query, limit=30)
                vec_list = vector_rank(q.query, limit=30)
                rrf_scores: dict[str, tuple[dict[str, object], float]] = {}
                for rank_i, (item, _) in enumerate(fts_list, start=1):
                    cid = str(item["chunk_id"])
                    prev = rrf_scores.get(cid, (item, 0.0))[1]
                    rrf_scores[cid] = (item, prev + 1.0 / (60 + rank_i))
                for rank_i, (item, _) in enumerate(vec_list, start=1):
                    cid = str(item["chunk_id"])
                    prev = rrf_scores.get(cid, (item, 0.0))[1]
                    rrf_scores[cid] = (item, prev + 1.0 / (60 + rank_i))
                merged = sorted(rrf_scores.values(), key=lambda pair: (-pair[1], str(pair[0]["chunk_id"])))
                if mode == "rrf":
                    ranked = merged[:20]
                    threshold = 0.020
                else:
                    cands = [
                        RerankCandidate(
                            id=str(item["chunk_id"]),
                            title=str(item["title"]),
                            heading_path=item["heading_path"],  # type: ignore[arg-type]
                            text=str(item["text"]),
                            base_score=sc,
                        )
                        for item, sc in merged[:24]
                    ]
                    by_id = {str(item["chunk_id"]): item for item, _ in merged[:24]}
                    pairs = await reranker.rerank(q.query, cands, top_n=20, force_enable=True)
                    ranked = [(by_id[cid], sc) for cid, sc in pairs if cid in by_id]
                    threshold = 0.35

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            latencies_ms.append(elapsed_ms)

            top_score = ranked[0][1] if ranked else 0.0
            if q.expected_doc_id is None:
                refusal_total += 1
                if top_score < threshold:
                    refusal_correct += 1
            else:
                in_scope_total += 1
                doc_ids = [str(item["doc_id"]) for item, _ in ranked]
                if q.expected_doc_id in doc_ids[:20]:
                    recall20_hits += 1
                if q.expected_doc_id in doc_ids[:10]:
                    pos = doc_ids[:10].index(q.expected_doc_id) + 1
                    ndcg10_sum += 1.0 / math.log2(pos + 1)
                if doc_ids and doc_ids[0] == q.expected_doc_id and top_score >= threshold:
                    citation_supported += 1

        latencies_ms.sort()
        p50 = statistics.median(latencies_ms)
        p95 = latencies_ms[min(len(latencies_ms) - 1, int(len(latencies_ms) * 0.95))]
        summary[mode] = {
            "recall_at_20": round(recall20_hits / max(in_scope_total, 1), 4),
            "ndcg_at_10": round(ndcg10_sum / max(in_scope_total, 1), 4),
            "citation_support_rate": round(citation_supported / max(in_scope_total, 1), 4),
            "refusal_accuracy": round(refusal_correct / max(refusal_total, 1), 4),
            "p50_ms": round(p50, 2),
            "p95_ms": round(p95, 2),
        }

    return {
        "corpus_documents": len(docs),
        "corpus_chunks": total_chunks,
        "total_queries": len(queries),
        "in_scope_queries": sum(1 for q in queries if q.expected_doc_id is not None),
        "refusal_queries": sum(1 for q in queries if q.expected_doc_id is None),
        "results": summary,
    }


def render_markdown(report: dict[str, object]) -> str:
    results: dict[str, dict[str, float]] = report["results"]  # type: ignore[assignment]
    lines = [
        "# PhysicsOS P2 中文物理教学 RAG 评测报告（≥100 题基准）",
        "",
        f"- 语料规模：{report['corpus_documents']} 篇中文物理讲义（{report['corpus_chunks']} 个公式/标题保护分块）",
        f"- 评测问题：{report['total_queries']} 条（领域内 {report['in_scope_queries']} 条 + 越权/域外拒答 {report['refusal_queries']} 条）",
        "- 切分策略：Markdown 标题层级追踪 + LaTeX `$...$`/`$$...$$` 与物理单位（`v_0`、`m/s^2` 等）原子保护",
        "",
        "| 检索模式 | Recall@20 | nDCG@10 | 引用支持率 (Top-1) | 拒答准确率 | P50 延迟 (ms) | P95 延迟 (ms) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    labels = {
        "fts": "FTS (BM25 词法)",
        "vector": "Vector (稠密向量)",
        "rrf": "RRF (混合融合)",
        "rrf_rerank": "RRF + Rerank (混合+重排)",
    }
    for key in ("fts", "vector", "rrf", "rrf_rerank"):
        m = results[key]
        lines.append(
            f"| {labels[key]} | {m['recall_at_20']:.4f} | {m['ndcg_at_10']:.4f} | "
            f"{m['citation_support_rate']:.4f} | {m['refusal_accuracy']:.4f} | "
            f"{m['p50_ms']:.2f} | {m['p95_ms']:.2f} |"
        )
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run P2 >=100 Chinese physics RAG evaluation.")
    parser.add_argument("--report", type=Path, help="Output Markdown report path")
    args = parser.parse_args()
    report = asyncio.run(run_benchmark())
    md = render_markdown(report)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(md, encoding="utf-8")
        args.report.with_suffix(".json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
