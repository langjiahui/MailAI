"""Route chat requests to mailbox tools and installed skills without asking a model to grant access."""

import json
import re
from datetime import date, timedelta

from .. import assistant_context, assistant_mail_context, assistant_runs, db, mail_assistant
from ..llm import client
from . import evidence, script_runner, skill_runtime, weekly_review, instruction, skills, skill_runs, reports, tasks, workiq

TOPICS = {
    "travel": r"出差|差旅|BSMS",
    "focus": r"重点客户|重点项目|客户覆盖",
    "response": r"交齐|收齐|报齐|交了没|提交了没|反馈|谁.*(?:交|报)|未提交|没交|没报|零报告|走访|提交率|提交情况",
    "readiness": r"完整|缺什么|缺哪|缺少|材料|缺件|差什么",
    "sources": r"依据|来源|取数|怎么算|从哪|看完整明细",
    "briefing": r"简报|总结|重点|结论|情况|解读|摘要",
}
RELATIVE_WEEK = r"本周|这周|上周|上上周|上星期|这个星期|这星期"
WHEN = rf"{RELATIVE_WEEK}|\d{{4}}-\d{{2}}-\d{{2}}"
WEEKLY = r"(?:营销|销售|业务)(?:团队|人员|部|同事|组|中心|经理|员)?的?(?:工作)?周报"
REPORT_REQUEST = re.compile(
    rf"(?:小邮[，,]?)?(?:请)?(?:帮我|给我|替我)?(?:再|重新)?(?:生成|制作|做|出|整理|汇总|分析)"
    rf"(?:一份)?(?P<week>{WHEN})的?(?P<report>{WEEKLY})(?:智能分析)?"
)
REPORT_COUNT = re.compile(
    rf"(?:请问)?(?P<week>{RELATIVE_WEEK})的?(?:(?:一共|共|总共)?(?:收到|收了|有)?(?:多少|几)封的?"
    r"(?P<after>营销|销售|业务)?周报(?:邮件)?"
    r"|(?P<before>营销|销售|业务)?周报(?:邮件)?(?:一共|共|总共)?(?:收到|有)?(?:多少|几)封)"
)
# These are mailbox operations, never catalog entries or persisted recipes.
BUILTINS = {
    "quotes": ("供应商报价对比", "报价", r"报价"),
    "collection": ("材料收集", "材料", r"材料|提交的附件"),
    "project": ("项目进展", "项目", r"项目(?:进度|进展|风险|动态|情况)"),
    "weekly": ("工作周报", "周报", r"工作周报|项目周报"),
    "cleanup": ("未读通知", "", r"未读(?:的)?通知"),
}
ANALYSIS = r"对比|比较|比一比|汇总|梳理|整理|复盘|总结|分析|核对|盘点|统计|归纳|评估|生成"
SEARCH = r"查找|搜索|检索|查询|找出|找一下|定时|每周|创建任务|设置提醒"
NEGATED = (
    r"不要|禁止|别用|别帮|不用|不运行|不必|无需|不想|不需要|切勿|暂不|不准|取消安装|如何使用|怎么用|能否"
)
OUTBOUND = r"发给|发送|转发|删除"
SKIP_AUTO = (
    rf"{SEARCH}|{NEGATED}|{OUTBOUND}|停止|取消|如何|清空|写信|写一封|起草|回复|催交|标为|设置|提醒"
    r"|今天|昨天|本月|上月|最近|过去|只看|这封|这些|那封|这几封|选中|所选|附件里"
)
WEEKLY_ACTION = (
    rf"{ANALYSIS}|谁.*交|没交|交齐|收齐|报齐|提交情况|交了没|提交了没|还差谁|缺谁|汇报材料"
    r"|做.{0,16}周报|制作|出一份|ppt|excel"
)

START = r"生成|制作|做一?份?|使用|运行|调用|分析|汇总|整理|出一份|执行|用|再做|再生成"
STALE = "这个技能已更新、停用或移除，请先在技能库核对。"
SCOPE = "这个技能需要查看当前账号的收件箱。请切换到全部邮件范围，移除附加材料后再试。"


def _last(conversation):
    if not conversation:
        return {}
    with db.conn() as c:
        row = c.execute(
            "SELECT harness_meta FROM assistant_messages WHERE conversation_id=? ORDER BY id DESC LIMIT 1",
            (conversation,),
        ).fetchone()
    if not row or not row[0]:
        return {}
    for art in json.loads(row[0]).get("artifacts", []):
        if art.get("kind") in ("skill_chat", "skill_session"):
            return art
    return {}


def _week(text):
    today = date.today()
    match = re.search(WHEN, text)
    if not match:
        return None
    value = match[0]
    if "-" in value:
        today = date.fromisoformat(value)
    return today - timedelta(days=today.weekday() + value.count("上") * 7)


def _builtin(kind, keyword=None):
    title, default, _ = BUILTINS[kind]
    return dict(
        name="",
        digest="",
        base=kind,
        title=title,
        instructions="",
        keyword=default if keyword is None else keyword,
        enabled=True,
    )


def _infer(q, enabled):
    """Only infer bounded read-only requests. Never inspect mail or ask a model to choose."""
    if len(q) > 180 or re.search(SKIP_AUTO, q):
        return []
    if re.search(WEEKLY, q) and re.search(WEEKLY_ACTION, q, re.I):
        return [s for s in enabled if s["name"] == skills.WEEKLY]
    if not re.search(ANALYSIS, q):
        return []
    # A generic subject such as "报价" should not silently bind a company-specific recipe.
    kinds = [kind for kind, (_, _, pattern) in BUILTINS.items() if re.search(pattern, q)]
    if len(kinds) > 1:
        return []
    candidates = [
        s
        for s in enabled
        if len(s["keyword"]) >= 2
        and s["keyword"].casefold() in q.casefold()
        and s["keyword"] not in ("工作", "邮件", "附件", "通知", "周报", "项目", "材料", "报价")
        and (not kinds or s["base"] == kinds[0])
    ]
    if len(candidates) > 1:
        # Prefer a specific phrase over its substring. Distinct matches require a choice.
        candidates = [s for s in candidates if not any(
            s["keyword"].casefold() != other["keyword"].casefold()
            and s["keyword"].casefold() in other["keyword"].casefold() for other in candidates)]
    if candidates or not kinds:
        return candidates
    kind = kinds[0]
    subject = re.search(r'(?:主题(?:包含|是|为)[「“"]?|[「“"])([^」”"，,。]{1,120})', q)
    if kind == "collection" and not subject and "材料" not in q:
        return [_builtin(kind, "")]
    keyword = subject[1] if subject else None
    if keyword is None and kind == "weekly" and "项目周报" in q:
        keyword = "项目周报"
    return [_builtin(kind, keyword)]


def _card(skill, **kw):
    if not skill["name"]:
        kw.update(builtin=skill["base"], keyword=skill["keyword"])
    return dict(kind="skill_chat", name=skill["name"], digest=skill["digest"], title=skill["title"], **kw)


def _native(skill, question, week, previous, topic, offline=False):
    prior = previous.get("run_id")
    if (
        prior
        and not week
        and not re.search(r"重新|补交|补齐|补好|补了|重跑|再生成|再跑|再核对|只要|只生成", question)
    ):
        row = skill_runs.get(prior)
        if row["state"] == "running" and re.fullmatch(
            r"(?:请)?(?:取消|停止)(?:本次|这次)?(?:生成|运行|分析|任务)?", question
        ):
            skill_runs.change(prior, "cancel")
            return "已停止这次分析。", previous
        if topic and row["result"].get("notes", {}).get(topic):
            return ("本机预览，未核验服务器。\n" if not row["options"]["verify"] else "") + row["result"][
                "notes"
            ][topic], dict(previous, compact=True)
        return "这是本次核对记录。", dict(previous, compact=False)
    old = skill_runs.get(prior)["options"] if prior and not week else {}
    if not week and not old:
        return "要看哪一周？可以直接回复“上周”“本周”或所在周的日期，例如 2026-11-30。", _card(
            skill, waiting=True, request=question[:160]
        )
    excel = bool(re.search(r"只(?:生成|要|出|做|导出)(?:一份)?\s*(?:excel|表格|汇总表)", question, re.I))
    data = dict(
        name=skill["name"],
        digest=skill["digest"],
        week=str(week or old["week"]),
        mode="excel" if excel else old.get("mode", "both"),
        verify=False,
        files={},
        resume=prior if old else "",
        bsms_from=old.get("bsms_from", ""),
        bsms_to=old.get("bsms_to", ""),
    )
    local = re.search(r"本地|本机|离线|免模型|不(?:用|要|调用|使用)(?:AI|模型|大模型)", question, re.I)
    if skill.get("review_target") and data["mode"] == "both" and not local:
        if offline:
            raise ValueError(weekly_review.CHANGED)
        data["ai_review"] = True
    key = skill_runs.submit(data)["id"]
    return f"正在按「{skill['title']}」核对 {data['week']} 开始的一周。结果和文件会显示在这里。", _card(
        skill, run_id=key, topic=topic
    )


def _analyze(skill, week, request, offline):
    if not week:
        return "想分析哪一周？可以回复“上周”“本周”或具体日期。", _card(
            skill, waiting=True, request=request[:160]
        )
    kind = skill["base"]
    keyword = skill["keyword"]
    if not keyword and kind not in ("weekly", "cleanup"):
        kw = re.search('主题(?:包含|是|为)[「“"]?([^」”"，,。]{1,120})', request)
        if not kw:
            return "请补充主题关键词，例如“主题包含交期”。", _card(
                skill, waiting="keyword", request=str(week)
            )
        keyword = kw[1]
    end = week + timedelta(days=6)
    spec = dict(skill=kind, keyword=keyword, start=str(week), end=str(end))
    if skill["name"]:
        spec.update(recipe=skill["name"], recipe_digest=skill["digest"])
    else:
        skill = dict(skill, keyword=keyword)
    result = tasks.preview(spec)
    rows = [r for r in result["rows"] if r["state"] == "received"]
    answer = [
        f"「{skill['title']}」{week} 至 {end}，匹配 {result['total']} 封，可用于本次分析 {len(rows)} 封。"
    ]
    if keyword:
        answer.append(f"范围为当前收件箱中主题包含「{keyword}」的邮件。")
    if result["partial"] or result["pending"]:
        answer.append(f"已核对 {result['scanned']} 封，仍有未核实的材料。如需持续跟进，可在简报中新建持续任务。")
    points = []
    if rows and kind != "cleanup" and not offline and reports.client.available():
        try:
            points = reports.analyze(
                kind,
                rows,
                dict(skill, instructions=skill["instructions"] + "\n用户本次要求：" + request[:500]),
            )
        except Exception:
            answer.append("AI 分析未完成，以下为本地核对结果。")
    if rows and not points:
        if kind != "cleanup":
            answer.append("以下为本机节选，尚未进行 AI 分析。")
        if len(rows) > 8:
            answer.append(f"以下仅展示前 8 封，另有 {len(rows) - 8} 封未展示。")
        for row in rows[:8]:
            parts = [row["subject"], row["excerpt"][:120]]
            parts.extend(f["name"] for f in row["files"] if f.get("name"))
            points.append(dict(text=" · ".join(filter(None, parts)), ids=[row["email_id"]]))
    return "\n".join(answer), _card(skill, week=str(week), points=points)


def _choices(candidates, question):
    return "匹配到多个技能，请选择一个，或输入 / 指定技能。", dict(
        kind="skill_menu",
        question=question,
        items=[dict(title=s["title"], name=s["name"], digest=s["digest"]) for s in candidates],
    )


def _instruction(payload, selected):
    if any(not s.get("enabled", True) for s in selected):
        return STALE, None
    if (
        (payload.mail_context and payload.email_ids != [payload.mail_context.email_id])
        or payload.images
        or payload.attachments
        or payload.email_ids == []
    ):
        return "请移除附加材料，并选择要分析的邮件或切换到全部邮件。", None
    local_request = re.search(r"(?:本地|本机|离线)(?!\s*(?:AI|模型))|免模型|不用\s*(?:AI|模型)", payload.question, re.I)
    if re.search(
        rf"{NEGATED}|{OUTBOUND}|停止|取消|do not|don't|delete|forward|send\b",
        re.sub(r"不用\s*(?:AI|模型)", "", payload.question, flags=re.I), re.I
    ):
        return "本次未启动技能。", None
    with db.conn() as c:
        selected = [skills.check(c, s["name"], s["digest"]) for s in selected]
    from .. import assistant_harness
    offline = payload.skill_only or local_request or not client.available() or assistant_harness.tools_unavailable()
    for skill in selected:
        spec = skill.get("runtime", {})
        if spec.get("model") == "none" or (spec.get("model") == "optional" and offline):
            if len(selected) != 1:
                return "请单独选择本地脚本技能。", None
            ids = payload.email_ids if spec.get("input") == "selected" else []
            if ids is None or len(ids) > script_runner.MAX_EMAILS:
                return "请先选择 1 至 30 封邮件再使用此技能。", None
            # Local scripts receive whole files. Never export a partially excluded selection.
            excluded = assistant_mail_context.in_scope(assistant_mail_context.exclusions(payload), ids)
            attachments = evidence.files_allowed(payload.question, payload.include_mail_attachments) and not excluded
            entry = spec["entrypoint"]
            aid = script_runner.create_approval(
                skill["name"], skill["digest"], entry, email_ids=ids,
                input_json=json.dumps({"question": payload.question}, ensure_ascii=False),
                include_attachments=attachments,
            )
            return "将按本地入口处理，不调用模型。请确认本次脚本和数据范围。", dict(
                kind="script_approval", id=aid, skill=skill["title"], name=skill["name"],
                digest=skill["digest"], script=entry, args=[], email_count=len(ids), local=True,
                include_attachments=attachments, allow_network=bool(skill.get("allow_network")))
    if offline:
        return "此技能需要支持工具调用的模型，请先配置并验证模型。", None
    return instruction.Run(payload, selected)


def _automatic_candidate(q):
    # Model selection is reserved for plausible mailbox tasks. Do not send
    # general chat, local commands or references to previous results to a selector.
    if re.search(
        rf"{SEARCH}|{NEGATED}|{OUTBOUND}|停止|取消|do not|don't|delete|forward|send\b|search\b|"
        r"外观|主题色|字号|字体|深色模式|浅色模式|语言设置|换肤|设置|提醒我|标记已读|归档|翻译|改写|润色",
        q,
        re.I,
    ):
        return False
    if assistant_context.is_bare_followup(q) or assistant_context.is_global_tasks(
        assistant_context.normalized(q)
    ):
        return False
    if not re.search(
        rf"{ANALYSIS}|邮件|来信|收件箱|到期|附件|待办|日程|跟进|逾期|提取|列出|审查|筛选|汇报|检查|排查|"
        r"哪些.+(?:未|没|还|需)|mail|inbox|follow.up|summari[sz]e|extract|report|analyse|analyze",
        q,
        re.I,
    ):
        return False
    from ..assistant_harness import tools_unavailable

    return not tools_unavailable()


def _report_count(when, label):
    # Count inbox messages independently of the search page and report deduplication.
    week = _week(when)
    end = week + timedelta(days=6)
    with db.conn() as c:
        total, specific = c.execute(
            f"""SELECT count(*), count(CASE WHEN instr(subject, ?) > 0 THEN 1 END)
                FROM emails WHERE {workiq.WHERE} AND instr(subject, '周报') > 0""",
            (label, str(week), str(end)),
        ).fetchone()
    answer = f"{week} 至 {end}，当前已同步收件箱中，主题含「周报」的有 {total} 封。"
    if label:
        answer += f"其中主题同时含「{label}」的有 {specific} 封。"
    return answer + "这里按邮件计数，补交和重复提交尚未合并，未核对附件内容。", None


def _route(payload):
    q = payload.question.strip().rstrip("。？?!！").strip()
    ref = payload.skill_ref
    if not q or len(q) > 1200:
        return ("请用 1 到 1200 个字说明要分析的内容。", None) if ref else None
    if not ref and re.match(r"^(?:小邮[，,：:\s]*)?(?:请|麻烦)?(?:帮我)?(?:记住|记下|记一下)", q):
        # Do not run a skill named inside an instruction to remember a preference.
        return None
    if payload.search_action or payload.alert_context:
        return (SCOPE, None) if ref else None
    compact = re.sub(r"\s+", "", q)
    count = REPORT_COUNT.fullmatch(compact) if not ref else None
    report = REPORT_REQUEST.fullmatch(compact) if not ref else None
    scoped = payload.email_ids is not None or payload.mail_context or payload.attachments or payload.images
    if payload.search_mode:
        # The composer inherits search mode after a result. Only a fresh, explicit
        # weekly task may leave it. A search-bar handoff has no preceding run.
        if ref or not (payload.search_run_id and payload.conversation_id):
            return (SCOPE, None) if ref else None
        challenge = re.fullmatch(rf"({RELATIVE_WEEK})?(?:应该|肯定)?不[只止]\d+封(?:的|吧|邮件)?", compact)
        if not (count or report or challenge):
            return None
        from .. import assistant_search

        try:
            run = assistant_search.get(payload.search_run_id, payload.conversation_id)
        except ValueError:
            return "上一次检索已失效，请新建对话后重试。", None
        if run["status"] != "complete":
            return None
        if challenge:
            prior = REPORT_REQUEST.fullmatch(
                re.sub(r"\s+", "", run.get("root_question", "")).rstrip("。？?!！")
            )
            if not prior or run.get("adjustment") or scoped:
                return None
            return _report_count(challenge[1] or prior["week"], prior["report"][:2])
    if count:
        return None if scoped else _report_count(count["week"], count["before"] or count["after"])
    if not ref and mail_assistant._direct_answer(q):
        return None
    payload = assistant_context.skill_scope(payload)
    if ref:
        # An explicit selection must never fall through to a different skill or a model.
        with db.conn() as c:
            skill = skills.check(c, ref.name, ref.digest)
        if skill["base"] == "instruction":
            return _instruction(payload, [skill])
        q = re.sub(r"\bthis week\b", "本周", q, flags=re.I)
        q = re.sub(r"\blast week\b", "上周", q, flags=re.I)
        return _invoke(payload, q, skill, {})
    if q.startswith("Run skill "):
        q = "运行技能 " + q[len("Run skill ") :]
    q = {"Last week": "上周", "This week": "本周"}.get(q, q)
    previous = _last(payload.conversation_id)
    catalog = skills.listing(summaries=True)
    enabled = [s for s in catalog if s["enabled"]]
    if report:
        # Do not send a search follow-up to arbitrary installed instructions.
        weekly = next((s for s in catalog if s["name"] == skills.WEEKLY and s["base"] == "native"), None)
        if weekly:
            return _invoke(payload, compact, weekly, {}) if weekly["enabled"] else (STALE, None)
        if payload.search_mode:
            return "当前邮箱尚未安装「营销周报智能分析」。请在「技能」页导入并启用后再生成周报。", None
    if re.fullmatch(
        r"(?:小邮[，, ]*)?(?:你|我|现在|当前|查看|列出|看看|显示|帮我看看|已安装的|安装的)*(?:有|能用|已安装|安装了|支持|可用的)*(?:哪些|什么|多少|所有|全部|我的)?(?:可用的?|已安装的?)?技能(?:列表|呢|有哪些)?",
        q,
    ):
        if not enabled:
            return "这个邮箱还没有启用技能。可以从精选列表安装，或在「技能」页导入自己的技能。", dict(
                kind="skill_menu", items=[], discover=True
            )
        return "当前邮箱可用的技能如下。直接告诉我技能名称和时间范围即可。", dict(
            kind="skill_menu", items=[dict(title=s["title"], name=s["name"]) for s in enabled]
        )
    explicit = bool(re.search(r"(?:使用|用|调用|运行|执行)技能", q))
    candidates = [
        s
        for s in catalog
        if any(
            t.casefold() in q.casefold()
            for t in (s["title"], s["name"])
            if explicit or q == t or len(t) >= 3 or "「" + t + "」" in q
        )
    ]
    if re.search(r"翻译|译成|这几个字|这个词|translate\b|rephrase\b|改写|润色", q, re.I) and not explicit:
        return None
    if (candidates or "技能" in q) and re.search(
        r"怎么(?:样)?(?:用|关闭|使用|开|停|卸载|安装|管理|移除|导入|更新)|如何(?:使用|停|禁|启|管理|导入)|"
        r"停用|禁用|关闭技能|卸载|移除技能|启用|有什么功能|有什么用|什么是|是什么|介绍一下|"
        r"how (?:do i|to)|disable|uninstall",
        q,
        re.I,
    ):
        return "请在小邮的「技能」页点击名称查看用途和权限。用右侧开关启用或停用，点「⋯」可更新或卸载。", None
    marketing = bool(re.search(WEEKLY, q))
    if marketing and not candidates and ("营销周报" in q or explicit):
        candidates = [s for s in catalog if s["name"] == skills.WEEKLY]
    if (
        not explicit
        and re.search(SEARCH, q)
        and not (
            candidates
            and re.match(r"^(?:请)?(?:结合|用|使用|调用)", q)
            and all(s["base"] == "instruction" for s in candidates)
        )
    ):
        return None
    if (
        not explicit
        and not re.search(rf"{NEGATED}|{OUTBOUND}", q)
        and not (
            payload.email_ids is not None or payload.mail_context or payload.attachments or payload.images
        )
    ):
        local = workiq.matches(q, enabled)
        if local and not candidates:
            if len(local) > 1:
                return _choices(local, q)
            return _invoke(payload, q, local[0], {})
    if any(s["base"] == "instruction" for s in candidates) and any(
        s["base"] != "instruction" for s in candidates
    ):
        return _choices(candidates, q)
    if candidates and all(s["base"] == "instruction" for s in candidates):
        if len(candidates) > 1:
            if len(candidates) > 3 or not re.search(r"结合|和|与|再用|然后|依次|同时| and ", q, re.I):
                return _choices(candidates, q)
            candidates.sort(
                key=lambda s: min(
                    q.casefold().index(t.casefold())
                    for t in (s["name"], s["title"])
                    if t.casefold() in q.casefold()
                )
            )
        return _instruction(payload, candidates)
    # An explicit skill wins above. Ordinary exports need no installed skill.
    from .. import native_documents
    if not candidates and native_documents.request(payload):
        return None
    if previous.get("kind") == "skill_session":
        if (
            not candidates
            and not explicit
            and re.match(
                r"^(?:改成|只看|那上周|那本周|上周呢|本周呢|再按|继续|只保留|重新|补充|再生成|改按|导出|重试)",
                q,
            )
        ):
            if payload.email_ids != previous["scope"]:
                return "邮件范围有变化，请重新指定技能。", None
            return _instruction(payload, previous["refs"])
        previous = {}
    topic = next((k for k, v in TOPICS.items() if re.search(v, q, re.I)), "")
    follow = (
        previous
        and len(q) <= 80
        and (
            re.fullmatch(rf"(?:那|换成|再看|看下|看一下|改成|就)?(?:{WHEN})(?:的|那周)?(?:呢|吧)?", q)
            or (
                previous.get("local_inbox")
                and re.fullmatch(r"(?:那|改成|换成)?(?:今天|昨天|本月|上月|最近[0-9]+天)(?:呢|吧)?", q)
            )
            or (previous.get("waiting") and q.startswith("主题"))
            or (
                previous.get("week")
                and re.match(
                    r"^(?:其中|只列|再按|改按|只看风险|只看交期|按项目|按供应商|再总结|再精简|只保留)", q
                )
            )
            or (
                previous.get("run_id")
                and (
                    re.search(
                        r"补齐|补了|补交|补好|重跑|重新核对|再生成|再跑|再核对|只要表格|只要Excel|^(?:取消|停止|查看结果|进度|下载|好了没|现在怎么样|还差什么)",
                        q,
                    )
                    or (topic and not re.search(r"邮件|收件箱|搜索|查找|发给|发送|写一封|回复给", q))
                )
            )
        )
    )
    if (
        not candidates
        and not explicit
        and not (previous.get("waiting") and q.startswith("主题"))
        and not (
            payload.email_ids is not None or payload.mail_context or payload.attachments or payload.images
        )
    ):
        inferred = _infer(q, enabled)
        if (
            not inferred
            and not payload.skill_only
            and not follow
            and not payload.search_run_id
            and _automatic_candidate(q)
        ):
            selected = instruction.choose(q, enabled)
            if selected:
                return _instruction(payload, selected)
        if len(inferred) == 1:
            return _invoke(payload, q, inferred[0], {})
        if inferred:
            return _choices(inferred, q)
    if not candidates and follow and not explicit and previous.get("builtin") in BUILTINS:
        return _invoke(payload, q, _builtin(previous["builtin"], previous.get("keyword")), previous)
    if not candidates and follow and not explicit:
        candidates = [
            s for s in catalog if s["name"] == previous["name"] and s["digest"] == previous["digest"]
        ]
        if not candidates:
            return STALE, None
    elif not candidates:
        if explicit:
            return "当前账号没有这个技能，请先在技能库导入并启用。", None
        return None
    elif not explicit and not (
        re.match(rf"^(?:小邮[，, ]*)?(?:请)?(?:帮我|给我|替我)?(?:{START})", q)
        or (
            re.search(WHEN, q)
            and (marketing or any(s["title"] in q and len(s["title"]) >= 3 for s in candidates))
            and not re.search("邮件|查找|搜索|找出|检索|只看|有没有|查询", q)
        )
        or (marketing and re.search(WEEKLY_ACTION, q, re.I) and not re.search(SKIP_AUTO, q))
        or (any(s["base"] == "workiq" for s in candidates) and workiq.matches(q, candidates))
        or any(q in (s["name"], s["title"]) for s in candidates)
    ):
        return None
    if len(candidates) > 1:
        exact = [s for s in candidates if q.endswith("技能 " + s["name"])]
        candidates = exact or [s for s in candidates if s["enabled"]]
        if not candidates:
            return STALE, None
        if len(candidates) != 1:
            return _choices(candidates, q)
    skill = candidates[0]
    if not skill["enabled"]:
        return STALE, None
    return _invoke(payload, q, skill, previous if follow else {})


def _invoke(payload, q, skill, previous):
    if payload.email_ids is not None or payload.mail_context or payload.attachments or payload.images:
        return SCOPE, None
    if re.search(rf"{NEGATED}|{OUTBOUND}", q):
        return "本次未启动技能。可以直接说“用「" + skill["title"] + "」分析上周”。", None
    if re.search(r"只看这封|仅这封|只分析这封|选中|所选|当前这封|仅限这封", q):
        return SCOPE, None
    if skill["base"] == "instruction":
        return _instruction(payload, [skill])
    if skill["base"] == "workiq":
        answer, points = workiq.analyze(skill, q)
        return answer, _card(skill, points=points, local_inbox=True)
    if previous.get("digest") != skill["digest"]:
        previous = {}
    request = (previous.get("request", "") + " " + q).strip()
    try:
        week = _week(request)
    except ValueError:
        return "请检查日期，例如 2026-11-30。", _card(skill, waiting=True)
    if len(re.findall(WHEN, request)) > 1:
        return "一次只能核对一周，请回复一个日期或周次。", _card(skill, waiting=True)
    if skill["base"] == "native":
        topic = next((k for k, v in TOPICS.items() if re.search(v, request, re.I)), "")
        return _native(skill, request, week, previous, topic, payload.skill_only)
    if previous.get("week") and not week:
        week = date.fromisoformat(previous["week"])
    return _analyze(skill, week, request, payload.skill_only)


def _save(conversation, question, result, payload=None):
    answer, card = result
    if not conversation or not db.assistant_conversation_exists(conversation):
        conversation = db.create_assistant_conversation(question[:36])
    user_id = db.add_assistant_message(conversation, "user", question)
    items = [card] if card else []
    meta = dict(artifacts=items)
    if payload:
        meta = assistant_mail_context.selection_meta(payload, meta, assistant_mail_context.exclusions(payload))
        if payload.mail_context and payload.email_ids == [payload.mail_context.email_id]:
            db.set_assistant_mail_context(conversation, payload.mail_context.model_dump())
        meta = assistant_runs.linked(payload, user_id, meta)
    mid = db.add_assistant_message(conversation, "assistant", answer, harness_meta=meta)
    return dict(
        answer=answer,
        conversation_id=conversation,
        sources=[],
        artifacts=[dict(a, message_id=mid) for a in items],
        **(dict(message_id=mid) if payload and payload.run_id else {}),
    )


def respond(payload, *, streaming=False):
    # Explicit report preferences can be saved locally even without a configured model.
    from .. import work_assistant

    question = payload.question.strip()
    if (not any((payload.skill_ref, payload.search_mode, payload.search_action, payload.alert_context,
                 payload.attachments, payload.images, payload.mail_context))
            and work_assistant.is_report_preference(question)):
        cid = payload.conversation_id
        if not cid or not db.assistant_conversation_exists(cid):
            cid = db.create_assistant_conversation(question[:36])
        user_id = db.add_assistant_message(cid, "user", question)
        answer = work_assistant.memory_reply(question)["answer"]
        meta = assistant_mail_context.selection_meta(payload, None, assistant_mail_context.exclusions(payload))
        mid = db.add_assistant_message(cid, "assistant", answer, harness_meta=assistant_runs.linked(payload, user_id, meta))
        return dict(answer=answer, conversation_id=cid, sources=[], artifacts=[],
                    **(dict(message_id=mid) if payload.run_id else {}))
    try:
        result = _route(payload)
    except ValueError as exc:
        result = (
            (
                str(exc)
                if str(exc)
                in (skill_runtime.NETWORK, skill_runtime.MISSING, weekly_review.CHANGED, skills.STALE, skill_runs.MISSING, "当前账号已有技能运行中", "请选择统计周的周一")
                else "技能未完成，请检查日期和材料。"
            ),
            None,
        )
    if isinstance(result, instruction.Run):
        return result if streaming else result.response()
    if result is not None:
        return _save(payload.conversation_id, payload.question.strip(), result, payload)


def supplement(data):
    conversation = data["conversation_id"]
    last = _last(conversation)
    if not last.get("run_id") or last["run_id"] != data["resume"] or last["digest"] != data["digest"]:
        raise ValueError("请在最近一次核对结果中补充材料")
    row = skill_runs.get(last["run_id"])
    if row["state"] == "running":
        raise ValueError("当前账号已有技能运行中")
    key = skill_runs.submit(data)["id"]
    return _save(
        conversation,
        "补充材料并重新核对" if data["files"] else "重新核对",
        ("已开始重新核对，之前的记录仍然保留。", dict(last, run_id=key, compact=False)),
    )


def stream(reply):
    events = [
        dict(type="meta", conversation_id=reply["conversation_id"]),
        dict(type="delta", content=reply["answer"]),
        *(dict(type="artifact", artifact=a) for a in reply["artifacts"]),
        dict(type="done", auto_filter=False, **(dict(message_id=reply["message_id"]) if reply.get("message_id") else {})),
    ]
    if any(a.get("kind") == "skill_chat" and a.get("run_id") for a in reply["artifacts"]):
        events.insert(1, dict(type="status", intent="mailbox", email_ids=None, message="正在核对当前收件箱"))
    for item in events:
        yield json.dumps(item, ensure_ascii=False) + "\n"
