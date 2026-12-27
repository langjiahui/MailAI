"""Cross-platform checks for mobile UI copy. No SDK, device or network required."""

from collections import Counter
from pathlib import Path
import re
import unittest
import xml.etree.ElementTree as ET


MOBILE = Path(__file__).resolve().parents[1] / "mobile"
HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff，。！？、；：（）]")
ENTRY = re.compile(r'^\s*"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)"\s*;\s*$')
FORMAT = re.compile(r"%(?:(\d+)\$)?(?:[-+#0 ]*\d*(?:\.\d+)?)?(l*[diuf]|s|@)")


def arguments(value):
    """Keep argument positions, allowing translators to reorder indexed arguments."""
    result = Counter()
    unindexed = 0
    for number, kind in FORMAT.findall(value.replace("%%", "")):
        if not number:
            unindexed += 1
            number = unindexed
        result[int(number), kind] += 1
    return result


class MobileLocalizationTest(unittest.TestCase):
    def assert_translation(self, original, english):
        self.assertTrue(english.strip())
        self.assertNotRegex(english, HAN)
        self.assertEqual(arguments(original), arguments(english))

    def android_table(self, folder):
        table = {}
        for path in sorted((MOBILE / "android/app/src/main/res" / folder).glob("*.xml")):
            for item in ET.parse(path).getroot():
                if item.tag not in ("string", "plurals") or item.get("translatable") == "false":
                    continue
                key = (item.tag, item.attrib["name"])
                self.assertNotIn(key, table)
                if item.tag == "string":
                    table[key] = {"other": "".join(item.itertext())}
                else:
                    table[key] = {v.attrib["quantity"]: "".join(v.itertext()) for v in item}
                    self.assertIn("other", table[key])
                    if folder == "values-en":
                        self.assertIn("one", table[key])
        self.assertTrue(table)
        return table

    def test_android_english_resources_and_plural_arguments(self):
        source, translated = self.android_table("values"), self.android_table("values-en")
        self.assertSetEqual(set(source), set(translated))
        for key, entries in translated.items():
            for quantity, english in entries.items():
                with self.subTest(key=key, quantity=quantity):
                    self.assert_translation(source[key]["other"], english)

    def ios_table(self, language):
        table = {}
        for path in (MOBILE / "ios/Resources" / f"{language}.lproj").glob("*.strings"):
            for line in path.read_text(encoding="utf-8").splitlines():
                if not line.strip() or line.lstrip().startswith(("//", "/*")):
                    continue
                entry = ENTRY.fullmatch(line)
                self.assertIsNotNone(entry, f"{path.name}: {line}")
                key = (path.name, entry[1])
                self.assertNotIn(key, table)
                table[key] = entry[2]
        self.assertTrue(table)
        return table

    def test_ios_english_resources_and_interpolation(self):
        source, translated = self.ios_table("zh-Hans"), self.ios_table("en")
        self.assertSetEqual(set(source), set(translated))
        for key, english in translated.items():
            with self.subTest(key=key):
                if key[0] == "Localizable.strings":
                    self.assertEqual(arguments(key[1]), arguments(source[key]))
                self.assert_translation(source[key], english)


if __name__ == "__main__":
    unittest.main()
