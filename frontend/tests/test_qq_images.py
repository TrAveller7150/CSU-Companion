from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import tempfile
import unittest

import academic
import batch
import timetable
import qq_images


class ImageTest(unittest.TestCase):
    def test_local_only_and_replay(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)/'db'
            timetable._timetable(path,dict(firstMonday='2026-09-07',courses=[{'course':'甲课程'}]))
            b = batch.Batch(SimpleNamespace(academic_db_path=path))
            text = '甲课程 下周四（12月31日）前提\n交实验报告，合并PDF'
            with patch('academic._post_json') as api, patch('qq_images.read',return_value=text) as read:
                for _ in range(2):
                    qq_images.scan(b,'a','g',{'a.jpg':1797838623},None)
                api.assert_not_called()
                read.assert_called_once()
                qq_images.scan(b,'a','g',{'duplicate.jpg':1797838623},None)
            item, = b.status()['pending']
            self.assertEqual(item['draft']['deadline'],'2026-12-31')
            self.assertEqual(item['draft']['course'],'甲课程')
            academic._handle_save(item,path)
            with patch('qq_images.read',return_value=text):
                qq_images.scan(b,'a','g',{'copy.jpg':1797838623},None)
            self.assertFalse(b.status()['pending'])
            self.assertEqual(len(academic._handle_list({},path)['tasks']),1)
