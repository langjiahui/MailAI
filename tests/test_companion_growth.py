"""Growth caps, deduplication, lifecycle hooks and atomic client-wide purchases."""
import sys
import json
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db, companion_growth as growth
from app.account_context import use
from app.web.routes.companion_growth import Heartbeat, Outfit, Pat, RestoreOutfit, pat
from pydantic import ValidationError


def test_outfit_collections():
    with tempfile.TemporaryDirectory() as root:
        account={'ACCOUNT_ID':'collections','DB_PATH':str(Path(root)/'mailai.db'),'IMAP_USER':'collections@example.test'}
        with use(account):
            db.init_db()
            with growth.connection() as c:
                c.execute('UPDATE companion_profile SET xp=50000,stamps=10000,earned=10000,equipped=?',
                          (json.dumps({'accessory':'scarf'}),))
                c.execute('INSERT INTO companion_inventory VALUES(?,?)',('scarf',growth._now().isoformat()))
            legacy=growth.snapshot()
            assert legacy['equipped']['neck']=='scarf'
            assert growth.snapshot()==legacy, 'Read-time migration is idempotent'
            for item in ('cap','satchel','wings'):
                growth.purchase(item,token='set-test-'+item)
            current=growth.snapshot()
            assert {key:current['equipped'][key] for key in ('head','neck','bag','back')}=={
                'head':'cap','neck':'scarf','bag':'satchel','back':'wings'}
            post=next(s for s in current['collections'] if s['id']=='post')
            assert post['owned']==3 and post['complete'] and post['completed_at']
            assert not next(s for s in current['collections'] if s['id']=='cloud')['complete']
            try:
                growth.equip('head','armor')
                raise AssertionError('Wrong attachment accepted')
            except ValueError: pass
            assert growth.snapshot()==current
            try:
                growth.equip_collection('star')
                raise AssertionError('Unowned set accepted')
            except ValueError: pass
            assert growth.snapshot()==current
            stamps=current['stamps']
            full=growth.equip_collection('post')
            assert full['stamps']==stamps and 'back' not in full['equipped']
            assert growth.equip_collection('post')==full, 'Set changes are free and repeatable'
            removed=growth.equip('neck','')
            assert 'neck' not in removed['equipped'] and removed['equipped']['head']=='cap'
            assert growth.equip('accessory','scarf')['equipped']['neck']=='scarf'
            growth.purchase('visor')
            replaced=growth.snapshot()
            assert replaced['equipped']['head']=='cap' and replaced['equipped']['face']=='visor'
            assert replaced['equipped']['neck']=='scarf' and replaced['equipped']['bag']=='satchel'
            partial=growth.equip_collection('cloud')
            assert partial['equipped']['face']=='visor' and partial['equipped']['back']=='wings'
            assert not {'head','neck','body','bag'}.intersection(partial['equipped'])
            # A failure partway through assembling a set must roll back the
            # entire outfit, including parts cleared before the error.
            real_wear=growth._wear
            def fail_midway(equipped,item):
                real_wear(equipped,item)
                if item=='scarf': raise RuntimeError('Interrupted assembly')
            try:
                with patch.object(growth,'_wear',side_effect=fail_midway): growth.equip_collection('post')
                raise AssertionError('Expected interrupted assembly')
            except RuntimeError: pass
            assert growth.snapshot()==partial
            for item in growth.COLLECTIONS['star']: growth.purchase(item)
            star=growth.equip_collection('star')
            assert star['equipped']['head']=='star_crest' and star['equipped']['body']=='armor'
            assert star['equipped']['back']=='mech_wings' and star['equipped']['palette']=='midnight'
            assert next(s for s in star['collections'] if s['id']=='star')['complete']
            db.init_db()
            assert growth.snapshot()==star, 'Restart keeps the complete outfit and keepsake'
            saved=Path(root)/'export.sqlite3';growth.export_store(saved)
            growth.equip('head','cap');growth.import_store(saved)
            assert all(s['complete'] for s in growth.snapshot()['collections'] if s['id'] in ('post','star'))


def test_atomic_outfit_undo():
    with tempfile.TemporaryDirectory() as root:
        account = {'ACCOUNT_ID':'undo','DB_PATH':str(Path(root)/'mailai.db'),'IMAP_USER':'undo@example.test'}
        with use(account):
            db.init_db()
            with growth.connection() as c:
                c.execute('UPDATE companion_profile SET xp=50000,stamps=10000,earned=10000,enabled=0')
            for item in ('cap','star_crest','scarf','satchel','visor','jacket','armor','wings','theme_baowu'):
                growth.purchase(item,token='undo-setup-'+item)
            with growth.connection() as c:
                legacy = {'head':'visor','body':'satchel','neck':'scarf','accessory':'visor','theme':'theme_baowu'}
                c.execute('UPDATE companion_profile SET equipped=?', (json.dumps(legacy),))
            migrated = growth.snapshot()['equipped']
            assert migrated == {'face':'visor','bag':'satchel','neck':'scarf','accessory':'visor','theme':'theme_baowu'}
            assert growth._outfit({'accessory':'visor'})['face'] == 'visor'
            assert growth._outfit({'accessory':'satchel'})['bag'] == 'satchel'
            for slot, item in (('head','cap'),('body','jacket'),('head','star_crest'),('body','armor')):
                request = Outfit(slot=slot,item=item)
                combined = growth.equip(request.slot, request.item)['equipped']
                assert combined[slot] == item and combined['face'] == 'visor' and combined['bag'] == 'satchel'
            assert 'cap' not in combined.values() and 'jacket' not in combined.values()
            assert growth.equip('bag','')['equipped']['body'] == 'armor'
            assert growth.equip('face','')['equipped']['head'] == 'star_crest'

            original = growth.equip_collection('post')
            view = lambda s: {slot:s['equipped'].get(slot,'') for slot in growth.WARDROBE_SLOTS}
            changed = growth.equip_collection('cloud')
            restored = growth.restore_outfit(view(original),view(changed))
            assert view(restored) == view(original)
            assert restored['stamps'] == changed['stamps'] and restored['xp'] == changed['xp']
            assert restored['equipped']['theme'] == 'theme_baowu'
            assert restored['items'] == changed['items'] and restored['purchases'] == changed['purchases']
            assert growth.restore_outfit(view(original),view(changed)) == restored, 'A lost undo response can be retried safely'
            legacy_undo = RestoreOutfit(
                look={'head':'cap','neck':'scarf','body':'satchel'},
                expected={'head':'visor','body':'jacket','back':'wings'},
            )
            assert growth.restore_outfit(legacy_undo.look.outfit(), legacy_undo.expected.outfit()) == restored
            newer = growth.equip('face','visor')
            try:
                growth.restore_outfit(view(changed),view(restored))
                raise AssertionError('Stale undo overwrote another window')
            except ValueError as exc:
                assert '其他窗口' in str(exc)
            assert growth.snapshot() == newer
            for invalid in ({**view(newer),'face':'cap'}, {**view(newer),'head':'jacket'}, {**view(newer),'bag':'armor'}):
                try:
                    growth.restore_outfit(invalid,view(newer))
                    raise AssertionError('Unowned item or wrong attachment accepted')
                except ValueError: pass
                assert growth.snapshot() == newer, 'Validation never clears a subset of slots'
            real_wear = growth._wear
            def interrupted(equipped,item):
                real_wear(equipped,item)
                if item == 'scarf': raise RuntimeError('Interrupted undo')
            try:
                with patch.object(growth,'_wear',side_effect=interrupted):
                    growth.restore_outfit(view(original),view(newer))
                raise AssertionError('Interrupted undo committed')
            except RuntimeError: pass
            assert growth.snapshot() == newer, 'A mid-restore failure rolls back every part'
            def concurrent_change(item):
                with use(account):
                    return growth.equip('head',item)
            # All operations share the same store. No undo may overwrite a
            # different head installed after the expected snapshot.
            with ThreadPoolExecutor(max_workers=2) as pool:
                outcomes=list(pool.map(concurrent_change,('cap','star_crest')))
            current=growth.snapshot()
            stale=next(s for s in outcomes if view(s)!=view(current))
            try:
                growth.restore_outfit(view(changed),view(stale))
                raise AssertionError('Concurrent stale undo accepted')
            except ValueError: pass
            assert growth.snapshot() == current
        for invalid in ({'look':{'head':None},'expected':{}}, {'look':{'head':'x'*33},'expected':{}}, {'look':{'theme':'theme_baowu'},'expected':{}}, {'look':{},'expected':{},'unknown':True}):
            try:
                RestoreOutfit(**invalid)
                raise AssertionError('Malformed outfit accepted')
            except ValidationError: pass


def test_growth_album():
    with tempfile.TemporaryDirectory() as root:
        account = {'ACCOUNT_ID':'album', 'DB_PATH':str(Path(root)/'mailai.db'), 'IMAP_USER':'album@example.test'}
        with use(account):
            db.init_db()
            with growth.connection() as c:
                day = growth._day(c, '2026-01-01')
                growth._credit(c, day, growth.STAGES[1]-1, 100)
                growth._save_day(c, day)
            before = growth.snapshot()
            assert growth.purchase_status('scarf', 'album-scarf') == {'receipt': None, 'stamps': 100}
            assert growth.snapshot() == before
            paid = growth.purchase('scarf', token='album-scarf', include_receipt=True)
            assert paid['receipt']['cost'] == 80
            assert growth.purchase_status('scarf', 'album-scarf')['receipt'] == paid['receipt']
            assert growth.purchase('scarf', 'album-duplicate', True)['receipt']['cost'] == 0
            assert growth.purchase_status('scarf', 'album-duplicate')['stamps'] == 20
            with growth.connection() as c:
                c.execute("UPDATE companion_profile SET style='ranger'")
                day = growth._day(c, '2026-01-02')
                growth._credit(c, day, 1, 0)
                growth._save_day(c, day)
                c.execute("UPDATE companion_profile SET style='nature', equipped='{}'")
                for n in range(3, 22):
                    day = growth._day(c, f'2026-01-{n:02d}')
                    growth._credit(c, day, 1, 0)
                    growth._save_day(c, day)
            profile = growth.snapshot()
            assert profile['history'][-1]['day'] > '2026-01-02'
            assert profile['milestones'][-1] == {
                'stage':2, 'day':'2026-01-02', 'style':'ranger', 'look':{'neck':'scarf'}}
            # An older profile can recover the date but has no historical outfit.
            with growth.connection() as c:
                c.execute("DELETE FROM companion_milestones WHERE stage=1")
                c.execute("DELETE FROM companion_imports WHERE id='album:dates:v1'")
            restored = growth.snapshot()['milestones']
            assert restored[0] == {'stage':1, 'day':'2026-01-01', 'style':None, 'look':None}
            assert restored[1] == profile['milestones'][1]
            assert growth.snapshot()['milestones'] == restored


def test_daily_pats():
    for payload in ({}, {'token':'short'}, {'token':'x'*81}, {'token':'bad token'},
                    {'token':'valid-token', 'xp':100}, {'token':'valid-token', 'amount':5}):
        try:
            Pat(**payload)
            raise AssertionError('Invalid pat request accepted')
        except ValidationError:
            pass
    now = datetime(2026, 12, 31, 23, 59, tzinfo=timezone(timedelta(hours=8)))
    with tempfile.TemporaryDirectory() as root, patch.object(growth, '_now', return_value=now) as clock:
        accounts = [dict(ACCOUNT_ID=name, DB_PATH=str(Path(root)/f'{name}.db'),
                         IMAP_USER=name+'@example.test') for name in ('work', 'personal')]
        for account in accounts:
            with use(account):
                db.init_db()
        with use(accounts[0]):
            # Existing day from before pats: preserve all earlier counts and do
            # not retroactively claim an unrelated quest when the pet is touched.
            with growth.connection() as c:
                day = growth._day(c, now.date().isoformat())
                day['counts']['read'] = 3
                growth._credit(c, day, growth.STAGES[1]-2, 7)
                growth._save_day(c, day)
                c.execute("UPDATE companion_profile SET last_tick=123,style='ranger'")
            first = pat(Pat(token='first-pat'))
            assert first['rules']['pat'] == {'cap':5, 'unit':1, 'xp':2, 'stamps':0}
            assert first['pat_xp'] == 2 and first['stage'] == 2
            assert first['milestones'][-1] == {'stage':2, 'day':'2026-12-31', 'style':'ranger', 'look':{}}
            assert first['today']['counts'] == {'read':3, 'pat':1}
            assert first['xp'] == growth.STAGES[1] and first['stamps'] == 7 and first['streak'] == 0
        with use(accounts[1]):
            assert growth.pat('first-pat') == {**first, 'pat_xp':0}

        def stroke(index):
            with use(accounts[index % 2]):
                return growth.pat(f'pat-token-{index//2}')['pat_xp']

        with ThreadPoolExecutor(max_workers=4) as pool:
            assert sum(pool.map(stroke, range(16))) == 8
        with use(accounts[0]):
            db.init_db()
            full = growth.snapshot()
            assert full['today']['counts']['pat'] == 5 and full['xp'] == first['xp'] + 8
            assert full['today']['stamps'] == full['stamps'] == 7 and full['streak'] == 0
            assert growth.pat('over-the-cap') == {**full, 'pat_xp':0}
            with growth.connection() as c:
                assert growth._profile(c)['last_tick'] == 123
                assert c.execute("SELECT COUNT(*) FROM companion_events WHERE key LIKE 'pat:%'").fetchone()[0] == 5
            clock.return_value = now + timedelta(minutes=1)
            fresh = growth.snapshot()
            assert growth.pat('first-pat') == {**fresh, 'pat_xp':0}
            paused = growth.set_enabled(False)
            assert growth.pat('paused-pat') == {**paused, 'pat_xp':0}
            growth.set_enabled(True)
            tomorrow = growth.pat('new-year-pat')
            assert tomorrow['today'] == {'counts':{'pat':1}, 'xp':2, 'stamps':0}
            assert tomorrow['xp'] == full['xp'] + 2
            # The first actual activity still earns the normal daily reward.
            active = growth.heartbeat('new-year-tick', clicks=1)
            assert active['streak'] == 1 and active['today']['xp'] == 12
            clock.return_value = now + timedelta(days=32)
            growth.heartbeat('cleanup-tick')
            with growth.connection() as c:
                assert not c.execute("SELECT 1 FROM companion_events WHERE key LIKE 'pat:%'").fetchone()


def main():
    test_growth_album()
    test_daily_pats()
    test_outfit_collections()
    test_atomic_outfit_undo()
    with tempfile.TemporaryDirectory() as root:
        context = {'ACCOUNT_ID':'growth-a','DB_PATH':str(Path(root)/'a.db'),'IMAP_USER':'a@example.test'}
        now = datetime(2026, 10, 10, 10, tzinfo=timezone(timedelta(hours=8)))
        with use(context), patch.object(growth, '_now', return_value=now):
            db.init_db(); db.init_db()
            assert growth.snapshot()['xp'] == 0
            # Historical imports and repeated processing never reward new mail.
            old = db.upsert_email({'uid':1,'arrival_kind':'history','status':'inbox'})
            db.finish_email_processing(old)
            assert growth.snapshot()['xp'] == 0
            received = db.upsert_email({'uid':2,'message_id':'<new@example.test>','arrival_kind':'new','status':'inbox'})
            db.finish_email_processing(received); db.finish_email_processing(received)
            assert growth.snapshot()['xp'] == 2
            assert growth.snapshot()['streak'] == 0
            # Same message imported into another folder earns once.
            clone = db.upsert_email({'uid':3,'folder':'Other','message_id':'<new@example.test>','arrival_kind':'new','status':'inbox'})
            db.finish_email_processing(clone)
            assert growth.snapshot()['xp'] == 2
            sent = db.create_sent_message({'to_addr':'b@example.test','body_html':'hello','subject':'fixture'})
            db.finish_sent_message(sent, ok=False)
            assert growth.snapshot()['today']['counts'].get('sent',0) == 0
            db.finish_sent_message(sent,ok=True); db.finish_sent_message(sent,ok=True)
            assert growth.snapshot()['today']['counts']['sent'] == 1
            assert growth.snapshot()['xp'] == 22  # 2 received +10 send +10 active-day bonus
            # Retrying a client batch or opening a mail again cannot double-credit.
            with patch.object(growth.time,'time',return_value=1000):
                first = growth.heartbeat('heartbeat-0001',active=10,reading=10,email_id=old,clicks=10,learn='guide.topic.mail')
                retry = growth.heartbeat('heartbeat-0001',active=10,reading=10,email_id=old,clicks=10,learn='guide.topic.mail')
                assert first == retry
                # Concurrent tabs cannot both claim the same elapsed wall time.
                other = growth.heartbeat('heartbeat-0002',active=10,reading=10,email_id=received)
                assert other['today']['counts']['active'] == 10
                assert other['today']['counts']['reading'] == 10
            with patch.object(growth.time,'time',return_value=1010):
                next_tick = growth.heartbeat('heartbeat-0003',active=10,reading=10,email_id=old)
                assert next_tick['today']['counts']['read'] == 1
            # Short foreground segments accumulate instead of losing the 8s reward.
            with patch.object(growth.time,'time',return_value=1014):
                fragment = growth.heartbeat('fragment-0001',active=4,reading=4,email_id=received)
                assert fragment['today']['counts']['read'] == 1
            with patch.object(growth.time,'time',return_value=1018):
                completed = growth.heartbeat('fragment-0002',active=4,reading=4,email_id=received)
                assert completed['today']['counts']['read'] == 2
            # Caps stop rewards but retain honest activity totals.
            with growth.connection() as c:
                c.execute('BEGIN IMMEDIATE')
                growth._award(c,'click',100)
                before = growth._snapshot(c)
                growth._award(c,'click',100)
                after = growth._snapshot(c)
                assert before['xp'] == after['xp']
                assert after['today']['counts']['click'] == 210
                growth._award(c,'read',3,key='quest-reader')
                assert growth._snapshot(c)['quests'][0]['complete']
            # Pause stops every source, including successful backend sends.
            growth.set_enabled(False)
            paused = growth.snapshot()
            growth.record('tool',key='pause-tool')
            growth.heartbeat('paused-tick-1',active=10,clicks=10)
            assert growth.snapshot() == paused
            growth.set_enabled(True)
            # Streak reset and seven-day bonus are independent of spending.
            for index in range(1,7):
                growth.record('learn',key=f'streak-{index}',now=now+timedelta(days=index))
            final = now + timedelta(days=6)
            assert growth._now() == now
            with patch.object(growth,'_now',return_value=final):
                assert growth.snapshot()['streak'] == 7
                assert growth.snapshot()['today']['xp'] == 10+30+5+10  # check-in, weekly, learn, quest
            growth.record('tool',key='after-gap',now=now+timedelta(days=9))
            with patch.object(growth,'_now',return_value=now+timedelta(days=9)):
                assert growth.snapshot()['streak'] == 1
            # Purchases validate stage, ownership, balance and slot server-side.
            try: growth.purchase('wings'); raise AssertionError('locked item bought')
            except ValueError: pass
            try: growth.equip('accessory','cap'); raise AssertionError('unowned item equipped')
            except ValueError: pass
            with growth.connection() as c:
                c.execute('UPDATE companion_profile SET xp=1200,stamps=1000 WHERE id=1')
            before = growth.snapshot()
            ranger = growth.set_style('ranger')
            assert ranger['style'] == 'ranger' and ranger['xp'] == before['xp'] and ranger['stamps'] == before['stamps']
            try: growth.set_style('unknown'); raise AssertionError('invalid style accepted')
            except ValueError: pass
            bought = growth.purchase('scarf')
            assert bought['xp'] == before['xp'] and bought['stamps'] == 920
            assert bought['equipped']['accessory'] == 'scarf'
            assert growth.purchase('scarf')['stamps'] == 920
            growth.equip('accessory','')
            assert 'accessory' not in growth.snapshot()['equipped']
            first_berry = growth.purchase('berry',token='berry-once-0001')
            replay = growth.purchase('berry',token='berry-once-0001')
            assert replay == first_berry
            assert replay['berry_today'] == 1
            try: growth.purchase('sky',token='berry-once-0001'); raise AssertionError('purchase token reused for different item')
            except ValueError: pass
            for index in range(2): growth.purchase('berry',token=f'berry-next-{index}')
            assert growth.snapshot()['xp'] == 1440
            assert len([r for r in growth.snapshot()['purchases'] if r['item'] == 'berry']) == 3
            try: growth.purchase('berry'); raise AssertionError('berry daily limit bypassed')
            except ValueError: pass
            with growth.connection() as c: c.execute('UPDATE companion_profile SET stamps=0 WHERE id=1')
            try: growth.purchase('sky'); raise AssertionError('overspent')
            except ValueError: pass
            assert growth.snapshot()['stamps'] == 0
            # Faults inside optional hooks cannot roll back or partially award mail.
            def partial_failure(c,*args,**kwargs):
                c.execute('UPDATE companion_profile SET xp=xp+999 WHERE id=1')
                raise RuntimeError('simulated optional growth fault')
            original = growth.snapshot()['xp']
            with patch.object(growth,'_award',side_effect=partial_failure), patch.object(growth.log,'exception'):
                db.finish_sent_message(sent,ok=True)
            assert db.get_sent_message(sent)['status'] == 'sent'
            assert growth.snapshot()['xp'] == original
        # Two concurrent first-time purchases spend once.
        with use(context), growth.connection() as c:
            c.execute('UPDATE companion_profile SET stamps=120,xp=240 WHERE id=1')
        def purchase_sky(_):
            with use(context): return growth.purchase('sky')
        with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(purchase_sky,range(2)))
        with use(context):
            saved = growth.snapshot()
            assert saved['stamps'] == 0
            assert saved['equipped']['palette'] == 'sky'
            assert saved['style'] == 'ranger'
            db.init_db()
            assert growth.snapshot() == saved
            assert growth.purchase('berry',token='berry-once-0001') == saved
            with patch.object(growth,'_now',return_value=now+timedelta(days=1)):
                next_day = growth.snapshot()
                assert next_day['berry_today'] == 0
                assert growth.purchase('berry',token='berry-once-0001')['stamps'] == next_day['stamps']
                assert growth.snapshot()['berry_today'] == 0
        # Concurrent consumable retries also charge once, not once per worker.
        with use(context), growth.connection() as c:
            c.execute('UPDATE companion_profile SET stamps=600 WHERE id=1')
        def purchase_berry(_):
            with use(context): return growth.purchase('berry',token='concurrent-berry')
        with patch.object(growth,'_now',return_value=now+timedelta(days=1)), ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(purchase_berry,range(2)))
        with use(context):
            assert growth.snapshot()['stamps'] == 480
            assert len([r for r in growth.snapshot()['purchases'] if r['item'] == 'berry']) == 4
            # Workspace themes have an independent slot and permanent ownership.
            try: growth.equip('theme','theme_baowu'); raise AssertionError('unowned theme applied')
            except ValueError: pass
            try: growth.equip('theme','sky'); raise AssertionError('pet palette applied as workspace theme')
            except ValueError: pass
            with growth.connection() as c: c.execute('UPDATE companion_profile SET stamps=1000 WHERE id=1')
            baseline = growth.snapshot()
            mono = growth.purchase('theme_monochrome',token='theme-mono-once')
            assert mono['stamps'] == 700 and mono['xp'] == baseline['xp']
            assert mono['equipped']['theme'] == 'theme_monochrome'
            assert mono['equipped']['palette'] == baseline['equipped']['palette']
            assert growth.purchase('theme_monochrome',token='theme-mono-once') == mono
            blue = growth.purchase('theme_baowu',token='theme-blue-once')
            assert blue['stamps'] == 220 and blue['equipped']['theme'] == 'theme_baowu'
            assert growth.purchase('theme_baowu')['stamps'] == 220
            growth.set_style('nature')
            assert growth.snapshot()['equipped'] == blue['equipped']
            growth.set_style('ranger')
            growth.equip('theme','theme_monochrome')
            assert growth.snapshot()['stamps'] == 220
            reset = growth.equip('theme','')
            assert 'theme' not in reset['equipped']
            assert all(item['owned'] for item in reset['items'] if item['slot'] == 'theme')
            themed = growth.equip('theme','theme_baowu')
            db.init_db()
            assert growth.snapshot() == themed
        with use({'ACCOUNT_ID':'growth-b','DB_PATH':str(Path(root)/'b.db'),'IMAP_USER':'b@example.test'}):
            db.init_db()
            assert growth.snapshot() == themed
            assert growth.snapshot()['scope'] == 'client'
            with growth.connection() as c: c.execute('ALTER TABLE companion_profile DROP COLUMN style')
            db.init_db()
            assert growth.snapshot()['style'] == 'nature'
        for invalid in ({'token':'bad'}, {'token':'valid-token','active':-1}, {'token':'valid-token','clicks':11}, {'token':'valid-token','reading':31}):
            try: Heartbeat(**invalid); raise AssertionError(invalid)
            except ValidationError: pass
    print('Companion growth caps, streaks, hooks, purchases, persistence and client-wide sharing passed')


if __name__ == '__main__': main()
