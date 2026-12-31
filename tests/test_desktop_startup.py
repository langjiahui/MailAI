"""Desktop startup ordering with isolated mail, scheduler and native window doubles."""
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import desktop, windows_desktop
from app.web import server

with patch('app.runtime_logging.configure_runtime_logging'):
    import run


class DesktopStartupTests(unittest.TestCase):
    def setUp(self):
        # Do not run a real worker shutdown, even when native startup fails.
        for target in ('app.dingtalk_remote.stop', 'app.weixin_remote.stop',
                       'app.task_notifications.stop_reminders', 'app.mailbox_jobs.stop_mailbox',
                       'app.mailbox_jobs.stop_outbox'):
            self.enterContext(patch(target))
        self.enterContext(patch.object(sys, 'frozen', True, create=True))
        self.enterContext(patch.object(sys, 'platform', 'darwin'))
        self.init = self.enterContext(patch.object(run.db, 'init_db'))
        self.restore = self.enterContext(patch.object(run.system_settings, 'initialize_current_account'))
        self.job = self.enterContext(patch.object(run.db, 'get_sync_job', return_value=None))
        self.enterContext(patch.object(run.db, 'save_sync_job'))
        self.enterContext(patch.object(server.pipeline, '_account_fetch_states', {}))
        self.enterContext(patch.object(server.pipeline, '_account_cancellations', {}))
        self.started = self.enterContext(patch.object(server, 'start_account_thread'))
        self.enterContext(patch.object(server.config, 'IMAP_USER', 'work@example.test'))
        self.enterContext(patch.object(server.config, 'IMAP_PASSWORD', 'fixture'))
        self.enterContext(patch.object(server.system_settings, '_load_registry', return_value={'accounts': {}}))
        self.cocoa = self.enterContext(patch.object(desktop, 'prepare_macos_window'))
        self.addCleanup(self.clear_startup)

    @staticmethod
    def clear_startup():
        if hasattr(server.app.state, 'desktop_startup'):
            del server.app.state.desktop_startup

    def test_mac_import_failure_precedes_mail_workers(self):
        def fail():
            self.assertIsNot(threading.current_thread(), threading.main_thread())
            raise RuntimeError('route setup failed')

        with patch.object(run, '_load_web_app', fail), patch.object(run, '_start_scheduler') as schedule:
            with self.assertRaisesRegex(RuntimeError, 'route setup failed'):
                run._run_app()
            schedule.assert_not_called()
            self.restore.assert_not_called()

    def test_cocoa_failure_precedes_account_access(self):
        def fail():
            self.assertIs(threading.current_thread(), threading.main_thread())
            raise RuntimeError('window unavailable')

        self.cocoa.side_effect = fail
        with patch.object(run, '_start_scheduler') as schedule:
            with self.assertRaisesRegex(RuntimeError, 'window unavailable'):
                run._run_app()
        self.init.assert_not_called()
        self.restore.assert_not_called()
        schedule.assert_not_called()

    def test_first_poll_is_not_interrupted_history(self):
        def schedule():
            self.job.assert_called_once_with()
            self.job.return_value = {'status': 'running', 'operation': 'poll'}
            return Mock()

        def window(app, port, poll):
            self.assertIs(app, server.app)
            server.startup_init()
            self.assertEqual([c.kwargs['name'] for c in self.started.call_args_list], ['mailai-repair-local-data'])
            self.init.assert_called_once_with()
            self.restore.assert_called_once_with()

        with patch.object(run, '_start_scheduler', side_effect=schedule), \
                patch.object(desktop, 'run_macos_window', side_effect=window):
            run._run_app()

    def test_windows_startup_failure_does_not_leak_interrupted_work(self):
        self.job.return_value = {'status': 'pending', 'operation': 'fetch_all'}
        with patch.object(sys, 'platform', 'win32'), patch.object(run, '_start_scheduler') as schedule, \
                patch.object(windows_desktop, 'run_windows_window', side_effect=RuntimeError('no listener')):
            with self.assertRaisesRegex(RuntimeError, 'no listener'):
                run._run_app()
        self.cocoa.assert_not_called()
        schedule.return_value.shutdown.assert_called_once_with(wait=False)
        self.assertFalse(hasattr(server.app.state, 'desktop_startup'))
        self.job.return_value = None
        server.startup_init()
        self.assertEqual(self.restore.call_count, 2)
        self.assertEqual([c.kwargs['name'] for c in self.started.call_args_list], ['mailai-repair-local-data'])

    def test_interrupted_work_and_single_use(self):
        server.app.state.desktop_startup = (server.config.DB_PATH, {'status': 'pending', 'operation': 'fetch_all'})
        server.startup_init()
        self.init.assert_not_called()
        self.assertEqual(self.started.call_args.kwargs['name'], 'mailai-resume-sync')
        self.started.reset_mock()
        server.startup_init()
        self.init.assert_called_once_with()
        self.restore.assert_called_once_with()
        self.assertEqual(self.started.call_count, 1)

    def test_paused_history_stays_paused_after_an_interrupted_poll(self):
        server.app.state.desktop_startup = (server.config.DB_PATH, {'status': 'running', 'operation': 'poll'})
        self.job.return_value = {'status': 'canceled', 'operation': 'fetch_all'}
        server.startup_init()
        self.job.assert_called_once_with('paused')
        self.assertEqual([c.kwargs['name'] for c in self.started.call_args_list], ['mailai-repair-local-data'])

    def test_database_switch_discards_prepared_state(self):
        server.app.state.desktop_startup = ('other.db', {'status': 'failed'})
        server.startup_init()
        self.init.assert_called_once_with()
        self.restore.assert_called_once_with()
        self.assertEqual(self.started.call_count, 1)


if __name__ == '__main__':
    unittest.main()
