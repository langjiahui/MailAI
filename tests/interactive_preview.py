"""Local sample mailbox walkthrough. No external model or mailbox access."""
import re
import time
from datetime import date

from app import assistant_harness, db, mail_assistant


def install():
    assistant_harness.client.available = lambda: True

    def preview(question, history=None, **kwargs):
        ids = kwargs.get('email_ids')
        with db.conn() as conn:
            rows = [dict(r) for r in conn.execute(
                "SELECT * FROM emails WHERE status='inbox' ORDER BY date DESC, id DESC")]
        if ids is not None:
            rows = [r for r in rows if r['id'] in ids]
        if '今天' in question:
            rows = [r for r in rows if r['date'][:10] == date.today().isoformat()]
        topic = next((t for t in ('合同', '培训', '周报') if t in question), '')
        if topic:
            rows = [r for r in rows if topic in r['subject']]
        if '重要' in question:
            rows.sort(key=lambda r: r['priority'] != '高')
        session = assistant_harness._HarnessSession(question, scope=ids, writing_context=False)
        if rows and re.search('起草|拟一封|写一封|创建待办|添加到待办|标已读|标记为已读', question):
            r = rows[0]
            if re.search('起草|拟一封|写一封', question):
                session._propose_reply_draft(dict(subject='Re: '+r['subject'], reply_to_email_id=r['id'],
                    body_text=f"您好，关于《{r['subject']}》，烦请反馈最新进展及预计完成时间。谢谢！"))
            if re.search('创建待办|添加到待办|标已读|标记为已读', question):
                session._propose_mail_actions(dict(email_ids=[m['id'] for m in rows],
                    action='create_todo' if '待办' in question else 'mark_read', title='跟进'+r['subject']))
        yield 'sources', mail_assistant._source_citations(rows)
        lines = ['**本地演示** · 仅按示例邮件筛选，未连接 AI 模型。']
        if session.artifacts:
            lines.append('以下仅供预览，未执行任何操作。')
        elif not rows:
            lines.append('当前范围没有匹配的示例邮件。')
        elif re.search('表格|成表|一张表', question):
            lines.append('| 主题 | 日期 | 优先级 | 附件 |\n|---|---|---|---|')
            lines.extend(f"| {r['subject']} [email_id:{r['id']}] | {r['date'][:10]} | {r['priority']} | {'有' if r.get('attachments') not in (None, '', '[]') else '无'} |" for r in rows)
        elif topic or re.search('总结|重要|梳理|汇报|进展|分析', question):
            lines.append(f"找到 {len(rows)} 封{topic}邮件，其中 {sum(r['priority']=='高' for r in rows)} 封为高优先级。")
            for title in dict.fromkeys(r['subject'] for r in rows):
                r = next(r for r in rows if r['subject']==title)
                lines.append(f"**{title}** · {r['priority']}优先级 [email_id:{r['id']}]\n\n{r['summary']}")
        else:
            lines.append('演示环境暂不支持这个请求。可以试试“总结今天的重要邮件”或“把采购合同整理成表格”。')
        for i, line in enumerate(lines):
            prefix = '' if not i else '\n' if line.startswith('|') and lines[i-1].startswith('|') else '\n\n'
            yield 'delta', prefix + line
            time.sleep(.18)
        for artifact in session.artifacts:
            yield "artifact", artifact

    assistant_harness.run_stream = preview
