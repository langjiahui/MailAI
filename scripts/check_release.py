"""Offline release gate. Explicit allowlist excludes live email/model tests.

Run with the same Python environment used to build the application.
"""
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Some Windows terminals still expose GBK to Python after `chcp 65001`.
os.environ["PYTHONUTF8"] = "1"
os.environ["PYTHONIOENCODING"] = "utf-8"
release_temp = ROOT / "build" / "release-temp"
release_temp.mkdir(parents=True, exist_ok=True)
os.environ.update(
    TEMP=str(release_temp),
    TMP=str(release_temp),
    TMPDIR=str(release_temp),
    LLM_API_KEY="",
    LLM_BASE_URL="https://api.deepseek.com",
)
for stream in (sys.stdout, sys.stderr):
    reconfigure = getattr(stream, "reconfigure", None)
    if reconfigure:
        reconfigure(encoding="utf-8", errors="backslashreplace")
TESTS = (
    'test_ci_pipeline.py',
    'test_release_desktop.py',
    'test_release_builds.py',
    'test_android_domestic_release.py',
    'test_credential_store.py',
    'test_keychain_startup.py',
    'test_macos_keychain.py',
    'test_macos_stable_reader.py',
    'test_macos_upgrade_auth.py',
    'test_macos_app_update.py',
    'test_macos_signing.py',
    'test_macos_menu.py',
    'test_macos_notifications.py',
    'test_macos_credential_vault.py',
    'test_macos_credential_agent.py',
    'test_i18n_service_copy.py',
    'test_i18n_native.py',
    'test_energy_scheduler.py',
    'test_companion_growth.py',
    'test_companion_client.py',
    'test_companion_gifts.py',
    'test_digest_recovery.py',
    'test_completion_features.py',
    'test_productivity.py', 'test_productivity_lifecycle.py', 'test_oauth_mail.py', 'test_mail_idle.py', 'test_attachment_text.py',
    'test_cc_reading.py',
    'test_mail_output.py',
    'test_mail_output_native.py',
    'test_trash_purge.py',
    'test_model_providers.py',
    'test_llm_visible_output.py',
    'test_model_usage.py',
    'test_contact_directory.py',
    'test_contact_tags.py',
    'test_mail_tags.py',
    'test_contact_pending_merge.py',
    'test_live_diagnostics.py', 'test_diagnostics_progress.py',
    'test_optimization_guards.py', 'test_interaction_fixes.py', 'test_pinyin_search.py', 'test_search_index_cost.py',
    'test_resource_safety.py',
    'test_mail_arrival_lifecycle.py', 'test_mail_fetch_resilience.py', 'test_mail_recovery.py', 'test_mail_analysis.py', 'test_mail_auto_recovery.py', 'test_dock_unread_sync.py',
    'test_maturity_hardening.py', 'test_automatic_backup.py',
    'test_portable_backup.py',
    'test_migration_rebind.py',
    'test_migration_counts.py',
    'test_backup_integrity.py',
    'test_backup_series.py',
    'test_mail_import.py',
    'test_mail_list_loading.py',
    'test_release_hardening.py',
    'test_android_release.py',
    'test_ios_release.py',
    'test_mobile_localization.py',
    'test_document_preview.py', 'test_spreadsheet_preview.py', 'test_spreadsheet_query.py', 'test_document_intelligence.py',
    'test_attachment_search_index.py', 'test_assistant_file_qa.py', 'test_attachment_preview.py', 'test_inline_attachments.py', 'test_multimodal.py', 'test_server_folder_preference.py',
    'test_assistant_attachments.py',
    'test_assistant_archives.py',
    'test_assistant_documents.py',
    'test_native_documents.py',
    'test_document_revisions.py',
    'test_document_intent.py',
    'test_document_receipt.py',
    'test_form_scenarios.py',
    'test_form_placeholders.py',
    'test_sheet_values.py',
    'test_assistant_library.py',
    'test_assistant_mail_context.py',
    'test_assistant_body.py',
    'test_assistant_images.py',
    'test_task_planner.py',
    'test_todo_grouping.py',
    'test_task_notifications.py',
    'test_secretary.py',
    'test_work_assistant.py',
    'test_work_assistant_upgrade.py',
    'test_work_memory.py',
    'test_writing_memory.py',
    'test_writing_memory_load.py',
    'test_sync_attention_state.py',
    'test_mail_bootstrap.py',
    'test_inbox_initialization.py',
    'test_workspace_maturity.py',
    'test_action_policy.py', 'test_rule_policy.py', 'test_retired_security_signals.py', 'test_mail_providers.py',
    'test_mail_reliability.py', 'test_client_regressions.py', 'test_safe_move.py',
    'test_attachment_center_history.py', 'test_quote_html.py', 'test_auto_sync_pause.py',
    'test_batch_move.py',
    'test_confirm_recovery.py',
    'test_feedback_moves.py', 'test_account_guard.py', 'test_workflow_closure.py', 'test_reply_recipients.py',
    'test_draft_thread.py', 'test_draft_lifecycle.py', 'test_folder_safety.py', 'test_sync_retry.py', 'test_system_settings.py',
    'test_email_identity.py',
    'test_assistant_harness.py',
    'test_assistant_evidence.py',
    'test_assistant_harness_ux.py',
    'test_agent_contracts.py',
    'test_skill_release.py',
    'test_mail_coverage.py',
    'test_agent_tasks.py',
    'test_agent_recurring.py',
    'test_skill_library.py',
    'test_weekly_review.py',
    'test_skill_runtime.py',
    'test_assistant_routing.py',
    'test_assistant_context.py',
    'test_send_outcome.py',
    'test_sent_archive.py',
    'test_desktop_shell.py',
    'test_desktop_startup.py',
    'test_advanced_search.py',
    'test_search_query.py',
    'test_search_handoff.py',
    'test_assistant_search_loop.py',
    'test_mail_notifications.py',
    'test_brand_assets.py',
    'test_macos_appearance.py',
    'test_macos_titlebar_native.py',
    'test_mail_navigation.py',
    'test_windows_shell.py', 'test_windows_appearance.py', 'test_windows_upgrade.py', 'test_release_update.py',
    'test_windows_startup_probe.py',
    'test_update_connection.py',
    'test_update_mirror.py',
    'test_update_routing.py',
    'test_update_channel.py',
    'test_inno_setup_discovery.py',
    'test_runtime_logging.py',
    'test_isolated_startup.py',
    'test_process_recovery.py', 'test_notarization.py',
    'test_mail_date_semantics.py',
    'test_history_ai_budget.py',
    'test_mail_enrichment.py',
    'test_async_seen_sync.py',
    'test_folder_sync.py', 'test_spam_folder_routing.py',
    'test_encoding_safety.py',
    'test_header_encoding.py',
    'test_html_style_summary.py',
    'test_release_encoding.py',
    'test_finding_presentation.py',
    'test_todo_order.py',
    'test_todo_insights.py',
    'test_thread_context.py',
    'test_conversation_progress.py',
    'test_conversation_changes.py',
    'test_correspondence.py',
    'test_bulk_trash.py',
    'test_trash_retry_limit.py',
    'test_thread_guard.py',
    'test_campaigns.py',
    'test_outgoing_guard.py',
    'test_preflight_gate.py',
    'test_signatures.py',
    'test_compose_ai_sections.py', 'test_share_storage.py', 'test_share_tasks.py', 'test_action_sync_status.py',
    'test_contacts.py', 'test_contact_identity.py', 'test_contact_name_ordering.py', 'test_sent_attachments.py', 'test_compose_file_tools.py', 'test_draft_completion_integrity.py',
    'test_mail_library.py',
    'test_chain_worker.py',
    'test_ioc_export.py',
    'test_feedback_analysis.py',
    'test_export_corpus.py',
    'test_assistant_actions.py',
    'test_assistant_plans.py',
    'test_assistant_organize.py',
    'test_assistant_follow.py',
    'test_assistant_cases.py',
    'test_assistant_review.py',
    'test_assistant_desk.py',
    'test_reference_status.py',
    'test_assistant_document_reply.py',
    'test_document_fill.py',
    'test_remote_document_reply.py',
    'test_ollama_preset.py',
    'test_semantic_search.py',
    'test_semantic_resilience.py',
    'test_desktop_platforms.py',
    'test_server_cleanup.py',
    'test_remote_control.py', 'test_remote_context.py', 'test_remote_resilience.py', 'test_remote_briefing.py',
    'test_remote_guidance.py', 'test_remote_help.py', 'test_remote_mail_format.py',
    'test_remote_transports.py', 'test_weixin_media.py', 'test_weixin_presence.py',
    'test_calendar_timeline.py',
    'test_periodic_briefing.py',
    'test_recipient_profiles.py',
    'test_todo_interactions.py',
    'test_triage_rules.py',
)


def main():
    node = shutil.which('node')
    if not node:
        raise SystemExit('Node.js is required for frontend release checks')
    commands = [[sys.executable, str(ROOT / 'tests' / name)] for name in TESTS]
    commands.append([sys.executable, str(ROOT / 'scripts/build_frontend.py'), '--check'])
    commands.append([sys.executable, str(ROOT / 'tests/evaluate.py'), '--gate'])
    commands.append([node, '--check', str(ROOT / 'app/web/static/bundle.js')])
    commands.append([node, '--check', str(ROOT / 'scripts/gift_issuer.js')])
    commands.append([node, str(ROOT / 'tests/test_diagnostics_progress.cjs')])
    commands.append([node, str(ROOT / 'tests/test_macos_drag_region.cjs')])
    if sys.platform == 'darwin':
        commands.append([sys.executable, str(ROOT / 'tests/test_mail_links_webkit.py')])
        commands.append([sys.executable, str(ROOT / 'tests/test_settings_scrollbar_webkit.py')])
        commands.append([sys.executable, str(ROOT / 'tests/test_reader_scrollbar_webkit.py')])
    commands += [[node, '--check', str(ROOT / 'app/web/static/server-cleanup.js')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/i18n.js')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/preferences.js')]]
    commands += [[node, str(ROOT / 'tests/test_i18n.cjs')],
                 [node, str(ROOT / 'tests/test_i18n_coverage.cjs')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/onboarding.js')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/mail-library.js')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/attachment-preview.js')]]
    commands += [[node, '--check', str(ROOT / 'app/web/static/app.js')],
                 [node, '--check', str(ROOT / 'app/web/static/productivity.js')],
                 [node, '--check', str(ROOT / 'app/web/static/mail-login.js')],
                 [node, '--check', str(ROOT / 'app/web/static/mail-reading-folds.js')],
                 [node, str(ROOT / 'tests/test_reading_folds.cjs')],
                 [node, str(ROOT / 'tests/test_productivity_ui.cjs')],
                 [node, str(ROOT / 'tests/test_interaction_fixes.cjs')],
                 [node, str(ROOT / 'tests/test_share_upload_races.cjs')],
                 [node, str(ROOT / 'tests/test_trash_navigation.cjs')],
                 [node, str(ROOT / 'tests/test_mailbox_navigation_race.cjs')],
                 [node, str(ROOT / 'tests/test_async_ui_safety.cjs')],
                 [node, str(ROOT / 'tests/test_digest_races.cjs')],
                 [node, '--check', str(ROOT / 'app/web/static/assistant-images.js')],
                 [node, '--check', str(ROOT / 'app/web/static/assistant-attachments.js')],
                 [node, '--check', str(ROOT / 'app/web/static/secretary.js')],
                 [node, '--check', str(ROOT / 'app/web/static/task-planner.js')],
                 [node, '--check', str(ROOT / 'app/web/static/task-notices.js')],
                 [node, '--check', str(ROOT / 'app/web/static/experience-polish.js')],
                 [node, '--check', str(ROOT / 'app/web/static/interaction-core.js')],
                 [node, str(ROOT / 'tests/test_sync_attention_ui.cjs')],
                 [node, str(ROOT / 'tests/test_transient_workspace_notice.cjs')],
                 [node, str(ROOT / 'tests/test_mail_context_undo.cjs')],
                 [node, str(ROOT / 'tests/test_assistant_sources.cjs')],
                 [node, '--check', str(ROOT / 'app/web/static/workspace.js')],
                 [node, '--check', str(ROOT / 'app/web/static/companion.js')],
                 [node, '--check', str(ROOT / 'app/web/static/companion-motion.js')],
                 [node, '--check', str(ROOT / 'app/web/static/companion-position.js')],
                 [node, '--check', str(ROOT / 'app/web/static/companion-life.js')],
                 [node, '--check', str(ROOT / 'app/web/static/mail-list-view.js')],
                 [node, '--check', str(ROOT / 'app/web/static/companion-growth.js')],
                 [node, '--check', str(ROOT / 'app/web/static/energy-ui.js')],
                 [node, str(ROOT / 'tests/test_energy_ui.cjs')],
                 [node, '--check', str(ROOT / 'app/web/static/energy-reminders.js')],
                 [node, str(ROOT / 'tests/test_energy_reminders.cjs')],
                 [node, str(ROOT / 'tests/test_workspace_polish.cjs')],
                 [node, str(ROOT / 'tests/test_workspace_accounts.cjs')],
                 [node, str(ROOT / 'tests/test_conversation_progress_ui.cjs')],
                 [node, str(ROOT / 'tests/test_attachment_center_recovery.cjs')],
                 [node, str(ROOT / 'tests/test_rule_center_ui.cjs')],
                 [node, str(ROOT / 'tests/test_settings_preferences.cjs')],
                 [node, str(ROOT / 'tests/test_account_settings_ui.cjs')],
                 [node, str(ROOT / 'tests/test_settings_unified_ui.cjs')],
                 [node, str(ROOT / 'tests/test_sync_progress_ui.cjs')],
                 [node, str(ROOT / 'tests/test_low_end_ui.cjs')],
                 [node, str(ROOT / 'tests/test_sent_read_state.cjs')],
                 [node, str(ROOT / 'tests/test_draft_queue.cjs')],
                 [node, str(ROOT / 'tests/test_mail_pages.cjs')],
                 [node, str(ROOT / 'tests/test_loading_buttons.cjs')],
                 [node, str(ROOT / 'tests/test_update_install_ui.cjs')],
                 [node, str(ROOT / 'tests/test_reading_context.cjs')],
                 [node, str(ROOT / 'tests/test_reading_header_ui.cjs')],
                 [node, str(ROOT / 'tests/test_review_actions.cjs')],
                 [node, str(ROOT / 'tests/test_assistant_ui.cjs')],
                 [node, str(ROOT / 'tests/test_assistant_harness_ux.cjs')],
                 [node, str(ROOT / 'tests/test_assistant_actions.cjs')],
                 [node, str(ROOT / 'tests/test_semantic_toggle.cjs')],
                 [node, str(ROOT / 'tests/test_assistant_markdown.cjs')],
                 [node, str(ROOT / 'tests/test_xiaoyou_brand.cjs')],
                 [node, str(ROOT / 'tests/test_summary_display.cjs')],
                 [node, str(ROOT / 'tests/test_correspondence_ui.cjs')],
                 [node, str(ROOT / 'tests/test_correspondence_selection.cjs')],
                 [node, str(ROOT / 'tests/test_settings_information_architecture.cjs')],
                 [node, str(ROOT / 'tests/test_contact_center.cjs')],
                 [node, str(ROOT / 'tests/test_mail_filters.cjs')],
                 [node, str(ROOT / 'tests/test_select_ui.cjs')],
                 [node, str(ROOT / 'tests/test_onboarding_state.cjs')],
                 [node, str(ROOT / 'tests/test_mail_range_selection.cjs')],
                 [node, str(ROOT / 'tests/test_inbox_insights.cjs')],
                 [node, str(ROOT / 'tests/test_risk_labels.cjs')],
                 [node, str(ROOT / 'tests/test_remote_images.cjs')],
                 [node, str(ROOT / 'tests/test_dark_theme_palette.cjs')],
                 [node, str(ROOT / 'tests/test_dark_dialog_surfaces.cjs')],
                 [node, str(ROOT / 'tests/test_ui_refinement.cjs')],
                 [node, str(ROOT / 'tests/test_cross_panel_sync.cjs')],
                 [node, str(ROOT / 'tests/test_model_privacy_ui.cjs')],
                 [node, '--check', str(ROOT / 'app/web/static/calendar-timeline.js')],
                 [node, '--check', str(ROOT / 'app/web/static/compose-guard.js')],
                 [node, '--check', str(ROOT / 'app/web/static/contact-persona.js')],
                 [node, '--check', str(ROOT / 'app/web/static/periodic-briefing.js')],
                 [node, '--check', str(ROOT / 'app/web/static/todo-quick-actions.js')],
                 [node, '--check', str(ROOT / 'app/web/static/triage-rules.js')],
                 [node, '--check', str(ROOT / 'app/web/static/mailai-state.js')],
                 [node, '--check', str(ROOT / 'app/web/static/share-links.js')],
                 [node, '--check', str(ROOT / 'app/web/static/signature-manager.js')],
                 [node, '--check', str(ROOT / 'app/web/static/backup-migration.js')],
                 [node, '--check', str(ROOT / 'app/web/static/pane-resizers.js')],
                 [node, '--check', str(ROOT / 'app/web/static/dashboard-charts.js')],
                 [node, str(ROOT / 'tests/test_frontend_modularization.cjs')]]
    # These large fixture suites can exceed 90 seconds on native Intel CI.
    # Give only those cases more time while keeping their complete assertions.
    intel_timeouts = {"test_mail_import.py": 240, "test_mail_list_loading.py": 240}
    intel_mac = sys.platform == "darwin" and platform.machine() == "x86_64"
    failures = []
    for command in commands:
        label = Path(command[-1]).name
        timeout = intel_timeouts.get(label, 90) if intel_mac else 90
        try:
            result = subprocess.run(
                command, cwd=ROOT, capture_output=True, text=True, timeout=timeout,
                env=os.environ.copy(), encoding="utf-8", errors="replace",
            )
            if result.returncode:
                failures.append(label)
                print(f'FAIL {label}\n{result.stdout}\n{result.stderr}', flush=True)
            else:
                print(f'PASS {label}', flush=True)
        except subprocess.TimeoutExpired:
            failures.append(label)
            print(f'TIMEOUT {label}', flush=True)
    print(f'Offline release checks: {len(commands) - len(failures)}/{len(commands)} passed')
    if failures:
        print(f'Failed checks: {", ".join(failures)}', flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
