"""Lists the tag names that HMRC prints in its layout for computations and in its guide, so that a test can check that no other name is used.

    python3 tests/ct/names.py <format.txt> <guide.txt>

Both are text made with pdftotext from HMRC's own PDFs. tests/ct/README.md says where they are.
"""
import json, re, sys
from pathlib import Path

words = lambda f: Path(f).read_text(encoding='utf-8', errors='replace')
name = re.compile(r'(?<![\w-])[A-Z][a-z]+(?:-[a-z]+)?(?:[A-Z0-9][A-Za-z0-9]*(?:-[a-z]+)?)+(?![\w-])')
found = set(name.findall(words(sys.argv[1])))
# One name is too long for its column, and is printed on two lines.
half = 'AdjustmentsOtherExpenditureNotWhollyAndExclusivelyForPurposesOfTrade'
if half in found and re.search(r'\bOrBusiness\b', words(sys.argv[1])):
    found -= {half, 'OrBusiness'}
    found.add(half + 'OrBusiness')
listed = words(sys.argv[2]).split('3.3.2 2013 dimensional taxonomy and beyond')[1].split('*Tax District')[0]
# A number at the end is the number of a footnote.
found = {n for n in found if not n[-1].isdigit()}
found |= set(re.findall(r'^([A-Z][A-Za-z]+)\*?$', listed, re.M))
Path(__file__).with_name('names.json').write_text(json.dumps(sorted(found), indent=1) + '\n')
print(len(found), 'names')
