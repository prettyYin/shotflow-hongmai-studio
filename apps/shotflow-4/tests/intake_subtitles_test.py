"""Synthetic subtitle tracks. No account, network, video files or real OCR."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import finished_subtitle_region as subtitles
import finished_material_audit as audit


def row(y,text):
    return ([[140,y],[400,y],[400,y+30],[140,y+30]],text,.99)


class SubtitleTests(unittest.TestCase):
    def locate(self,rows):
        frames=[np.zeros((960,540,3),np.uint8) for _ in rows]
        timeline=[0,.12,1.6,1.95][:len(rows)]
        with patch.object(subtitles,'RapidOCR') as reader:
            reader.return_value.side_effect=[(r,None)for r in rows]
            return subtitles.locate_auto(frames,None,timeline,2.1)

    def test_motion_uses_pts_and_not_number_of_frames(self):
        result=self.locate([[row(645,'开盖')],[row(645,'取出')],[row(355,'展示')],[row(355,'拍开')]])
        self.assertEqual(result['parts'],[{'start':0,'end':1.6},{'start':1.6,'end':2.1}])

    def test_simultaneous_lanes_are_not_merged_or_ignored(self):
        with self.assertRaisesRegex(ValueError,'多个字幕区'):
            self.locate([[row(650,'台词甲'),row(400,'栏目一')],[row(650,'台词乙'),row(400,'栏目二')]])

    def test_labels_and_footer_have_clearance(self):
        result=self.locate([[row(665,'画面甲'),row(780,'再看亿遍')],[row(665,'画面乙'),row(780,'再看亿遍')]])
        self.assertLess(result['y']+result['height'],780/960)
        with self.assertRaisesRegex(ValueError,'重叠'):
            self.locate([[row(665,'画面甲'),row(699,'再看亿遍')],[row(665,'画面乙'),row(699,'再看亿遍')]])

    def test_minor_whole_frame_delta_still_rejects_damaged_label(self):
        region=(130,480,200,498)
        delta=np.zeros((640,360),dtype=np.float32)
        self.assertFalse(audit.damaged_label(delta,region))
        delta[480:484,130:200]=70
        self.assertTrue(audit.damaged_label(delta,region))
        self.assertTrue(audit.residual_edge((50,30,190,60),'推开后',(62,32,80,36),'推',(44,40,192,70)))
        self.assertFalse(audit.residual_edge((50,30,190,60),'推开后',(62,32,80,36),'另',(44,40,192,70)))

    def test_fast_path_keeps_head_tail_anchors_and_large_regions_full(self):
        self.assertEqual([i for i in range(12) if audit.can_use_quick(i,12,100)],[3,4,6,7,8])
        self.assertFalse(audit.can_use_quick(4,12,210))

    def test_fallback_on_low_score_labels_and_partial_boxes(self):
        image=np.zeros((130,540,3),np.uint8)
        for text,score,top in [('眼下点涂',.81,45),('再看亿遍',.99,45),('普通字幕',.99,32)]:
            calls=[]
            def original(_a,**_kw):
                calls.append(1)
                return [],None
            def quick(_a,**_kw):return [[row(top,text)[0],text,score]],None
            audit.read_pair(original,quick,image,image,0,120,(100,32,430,90))
            self.assertEqual(len(calls),2)

    def test_fast_path_cannot_accept_a_textured_residual(self):
        before=np.zeros((130,540,3),np.uint8)
        after=before.copy()
        after[52:67,201:254]=30
        calls=[]
        def original(_a,**_kw):
            calls.append(1)
            return [row(45,'眼下点涂')],None
        def quick(_a,**_kw):return [row(45,'眼下点涂')],None
        words,_=audit.read_pair(original,quick,before,after,0,120,(100,32,430,90))
        self.assertTrue(words)
        self.assertEqual(len(calls),2)


if __name__=='__main__':unittest.main()
