"""Regression cases for the stable connector release contract."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    'connector_release', Path(__file__).parents[1] / 'scripts/reminders-connector-release.py'
)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class ConnectorReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.lock = self.directory / 'source.json'
        self.stage = self.directory / 'prepared'
        self.original = {'version': '1.0.0', 'build': 13, 'sha256': 'a' * 64}
        self.lock.write_text(json.dumps(self.original))
        self.zip_bytes = b'archive with synthetic signature'
        self.version = '1.1.0'
        self.build = 14
        self.draft = self.prerelease = False
        self.requests = []

    def fixtures(self):
        uri = f'https://github.com/{release.REPOSITORY}/releases/download/v{self.version}'
        documents = {}
        assets = []
        lock = {'version': self.version, 'build': self.build, 'sha256': digest(self.zip_bytes)}
        for name, contents in [
            (f'RemindersConnector-{self.version}.json', json.dumps(lock).encode()),
            (f'RemindersConnector-{self.version}-macos-universal.zip', self.zip_bytes),
        ]:
            url = f'{uri}/{name}'
            documents[url] = contents
            assets.append({'name': name, 'browser_download_url': url, 'state': 'uploaded',
                           'digest': 'sha256:' + digest(contents), 'size': len(contents)})
        documents[release.LATEST] = json.dumps({
            'tag_name': 'v' + self.version, 'draft': self.draft, 'prerelease': self.prerelease,
            'assets': assets,
        }).encode()
        return documents, lock

    def run_command(self, argv, documents, *, reject_signature=False):
        def request(url, destination, _limit):
            self.requests.append(url)
            destination.write_bytes(documents[url])

        with patch('sys.argv', argv), patch.object(release, 'download', request), patch.object(
            release, 'verify_app', side_effect=ValueError('signature error') if reject_signature else None,
        ) as verify:
            result = release.main()
        return result, verify

    def prepare(self, documents, **kwargs):
        return self.run_command(['resolver', str(self.lock), '--stage', str(self.stage)], documents, **kwargs)

    def test_api_token_is_only_sent_to_latest_metadata_through_stdin(self):
        token = 'test-github-token'
        documents, _ = self.fixtures()
        asset_url = next(url for url in documents if url.endswith('.zip'))
        destination = self.directory / 'download'
        with patch.dict(os.environ, {'GH_TOKEN': token}), patch.object(release.subprocess, 'run') as curl:
            release.download(release.LATEST, destination, 1024)
            release.download(asset_url, destination, 1024)
        metadata_call, asset_call = curl.call_args_list
        self.assertEqual(metadata_call.args[0][-3:], ['--header', '@-', release.LATEST])
        self.assertNotIn(token, ' '.join(map(str, metadata_call.args[0])))
        self.assertEqual(metadata_call.kwargs['input'], f'Authorization: Bearer {token}\n')
        self.assertNotIn('@-', asset_call.args[0])
        self.assertIsNone(asset_call.kwargs['input'])

    def test_new_stable_is_locked_with_the_bytes_that_were_verified(self):
        documents, lock = self.fixtures()
        result, verify = self.prepare(documents)
        self.assertEqual(result, 0)
        self.assertEqual(release.read_lock(self.stage / release.LOCK), lock)
        self.assertEqual((self.stage / release.ARCHIVE).read_bytes(), self.zip_bytes)
        self.assertEqual(verify.call_args.args[1], lock)
        self.assertEqual(release.read_lock(self.lock), self.original)

    def test_draft_prerelease_and_decreasing_build_are_rejected(self):
        for draft, prerelease, build in [(True, False, 14), (False, True, 14), (False, False, 13)]:
            with self.subTest(draft=draft, prerelease=prerelease, build=build):
                self.draft, self.prerelease, self.build = draft, prerelease, build
                result, verify = self.prepare(self.fixtures()[0])
                self.assertEqual(result, 1)
                self.assertFalse(self.stage.exists())
                verify.assert_not_called()

    def test_same_version_cannot_change_bytes(self):
        self.version = self.original['version']
        self.build = self.original['build']
        result, verify = self.prepare(self.fixtures()[0])
        self.assertEqual(result, 1)
        self.assertFalse(self.stage.exists())
        verify.assert_not_called()

    def test_corruption_and_invalid_signature_leave_no_staged_lock(self):
        documents, _ = self.fixtures()
        result, verify = self.prepare(documents, reject_signature=True)
        self.assertEqual(result, 1)
        verify.assert_called_once()
        self.assertFalse(self.stage.exists())
        archive_url = next(url for url in documents if url.endswith('.zip'))
        documents[archive_url] = b'other bytes'
        result, verify = self.prepare(documents)
        self.assertEqual(result, 1)
        verify.assert_not_called()
        self.assertFalse(self.stage.exists())
        self.assertEqual(release.read_lock(self.lock), self.original)

    def test_publish_check_requires_packaged_lock_to_still_be_current(self):
        documents, lock = self.fixtures()
        argv = ['resolver', str(self.lock), '--check']
        result, _ = self.run_command(argv, documents)
        self.assertEqual(result, 1)
        self.lock.write_text(json.dumps(lock))
        self.requests.clear()
        result, verify = self.run_command(argv, documents)
        self.assertEqual(result, 0)
        self.assertTrue(all(not url.endswith('.zip') for url in self.requests))
        verify.assert_not_called()


if __name__ == '__main__':
    unittest.main()
