import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import assistant_harness


class TestAssistantHarnessUx(unittest.TestCase):
    def test_deadline_intent_ignores_incidental_mail_status(self):
        actions = assistant_harness._build_suggested_actions(
            "已逾期，截止日期见系统通知。未读为0，可批量标记为待办提醒。", [{"id": 1}], [], {}, "还有什么需要抓紧处理")
        self.assertEqual([a["label"] for a in actions], ["起草催办邮件", "整理截止提醒"])
        self.assertTrue(all("email_ids" not in a for a in actions))

    def test_build_suggested_actions_extracts_grounded_actions(self):
        sources = [
            {"id": 393, "subject": "IAI: 订阅推送"},
            {"id": 392, "subject": "IAI: 天气推送"},
        ]
        answer = "分析完成。需要我生成“IAI 订阅推送”的分流规则，或把这些邮件批量标为已读吗？也可以帮你起草一封核实邮件。"
        actions = assistant_harness._build_suggested_actions(answer, sources, [], {})
        self.assertEqual(len(actions), 3)
        labels = [a["label"] for a in actions]
        self.assertTrue(any("IAI 订阅推送" in lb for lb in labels))
        self.assertTrue(any("批量标为已读（2 封）" == lb for lb in labels))
        self.assertTrue(any("起草" in lb for lb in labels))
        self.assertEqual(actions[0]["email_ids"], [393, 392])

    def test_build_suggested_actions_skips_existing_artifact_kinds(self):
        sources = [{"id": 10, "subject": "通知"}]
        answer = "需要生成分流规则或批量标为已读吗？"
        artifacts = [{"kind": "triage_rule_proposal"}, {"kind": "batch_action_proposal"}]
        actions = assistant_harness._build_suggested_actions(answer, sources, artifacts, {})
        self.assertEqual(actions, [])

    def test_build_suggested_actions_suggests_table_for_attachments(self):
        sources = [{"id": 21, "subject": "周报"}]
        actions = assistant_harness._build_suggested_actions("已查看周报邮件。", sources, [], {21: 2})
        self.assertEqual(len(actions), 1)
        self.assertIn("对比表", actions[0]["label"])
        self.assertEqual(actions[0]["email_ids"], [21])


if __name__ == "__main__":
    unittest.main()
