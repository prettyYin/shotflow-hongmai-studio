import unittest
from unittest.mock import patch

import continuity_check as continuity


class ContinuityTest(unittest.TestCase):
    scenes = [
        {'id': 'left', 'start': 0, 'end': 4},
        {'id': 'right', 'start': 4, 'end': 8},
    ]

    def check(self, cuts, same=True, actual_cut='separate'):
        with patch.object(continuity, 'sample', side_effect=lambda _, time: time), \
             patch.object(continuity, 'same_view', return_value=same) as near, \
             patch.object(continuity, 'returns_to_view', return_value=False), \
             patch.object(continuity, 'evidence', return_value=actual_cut) as at_cut:
            notes = continuity.inspect(object(), self.scenes, cuts)
            return [entry['link'] for entry in notes if 'previousId' in entry], near, at_cut

    def test_distant_insert_on_either_side_uses_boundary_frames(self):
        for cuts in ([2.8], [5.2], [2.8, 5.2]):
            with self.subTest(cuts=cuts):
                links, near, at_cut = self.check(cuts)
                self.assertEqual(links, ['same'])
                near.assert_any_call(3.87, 4.13)
                self.assertEqual(at_cut.call_count, len(cuts))

    def test_nearby_cut_is_used_even_with_other_inserts(self):
        links, near, at_cut = self.check([2.8, 4.12, 5.2])
        self.assertEqual(links, ['separate'])
        near.assert_not_called()
        before, after = at_cut.call_args_list[0].args
        self.assertTrue(all(time < 4.12 for time in before))
        self.assertTrue(all(time > 4.12 for time in after))

    def test_different_angle_at_real_cut_can_stay_together(self):
        links, _, _ = self.check([4.12], actual_cut='same')
        self.assertEqual(links, ['same'])

    def test_unclear_boundary_keeps_review_marker(self):
        links, _, at_cut = self.check([5.2], same=False)
        self.assertEqual(links, ['uncertain'])
        self.assertEqual(at_cut.call_args_list[0].args, ([3.87, 3.78], [4.13, 4.22]))

    def test_visible_motion_at_boundary_can_still_be_continuous(self):
        links, _, _ = self.check([2.8], same=False, actual_cut='same')
        self.assertEqual(links, ['same'])

    def test_no_cut_uses_existing_continuous_shot_default(self):
        links, near, at_cut = self.check([])
        self.assertEqual(links, [])
        near.assert_not_called()
        at_cut.assert_not_called()

    def test_clear_visual_cut_inside_speech_is_returned(self):
        with patch.object(continuity, 'sample', return_value=1), \
             patch.object(continuity, 'same_view', return_value=True), \
             patch.object(continuity, 'evidence', return_value='separate'):
            self.assertIn({'id': 'right', 'cut': 5.2, 'link': 'separate'},
                          continuity.inspect(object(), self.scenes, [5.2]))

    def test_gap_requires_same_view_and_no_cut(self):
        scenes = [self.scenes[0], {**self.scenes[1], 'start': 4.9}]
        with patch.object(continuity, 'sample', return_value=1), \
             patch.object(continuity, 'same_view', return_value=True):
            self.assertEqual(continuity.inspect(object(), scenes, [])[0]['bridgeGap'], True)
            self.assertEqual(continuity.inspect(object(), scenes, [4.4]), [])
