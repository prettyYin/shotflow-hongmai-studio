import unittest
import cv2
import numpy as np
from recognition_ocr import outlined_run


class TestOutline(unittest.TestCase):
    def test_stroke_not_banner(self):
        patch = np.zeros((64, 208, 3), np.uint8)
        for x in (54, 106):
            for y in (6, 23, 40):
                cv2.rectangle(patch, (x, y), (x + 46, y + 16), (129,138,250), -1)
                cv2.rectangle(patch, (x + 3, y + 3), (x + 43, y + 13), (255,255,255), -1)
        def classify():
            return outlined_run(cv2, np, patch, (patch[:,:,1] == 138).astype('uint8'), '看看对比')
        self.assertEqual(classify(), ([1,2], '#FA8A81'))
        patch[:,52:156] = (129,138,250)
        self.assertIsNone(classify())
        patch[:,52:156] = (255,255,255)
        self.assertIsNone(classify())


if __name__ == '__main__':
    unittest.main()
