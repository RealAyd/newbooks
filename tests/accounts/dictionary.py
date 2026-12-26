"""Takes what the tests need out of the Financial Reporting Council's dictionary: python3 -I dictionary.py <its folder> <folder of accounts> <detail.ts> > dictionary.json"""
import glob, json, os, re, sys
from lxml import etree

folder, accounts, detail = sys.argv[1:4]
XS, XL, LINK, XBRLI = ('{%s}' % n for n in ('http://www.w3.org/2001/XMLSchema', 'http://www.w3.org/1999/xlink', 'http://www.xbrl.org/2003/linkbase', 'http://www.xbrl.org/2003/instance'))
parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True)
used = set()
for page in glob.glob(accounts + '/*.html'):
    text = open(page, encoding='utf8').read()
    used |= set(re.findall(r'<ix:non\w+ name="([^"]+)"', text))
# Any account can turn up in the detailed profit and loss account, so every name it may be given has to be right, not only the ones in the samples.
used |= {n for n in re.findall(r"'((?:core|dpl|direp):[\w-]+)'", open(detail, encoding='utf8').read()) if not n.endswith('Dimension')}
known, by_id = {}, {}
for f in glob.glob(folder + '/**/*.xsd', recursive=True):
    root = etree.parse(f, parser).getroot()
    space = (root.get('targetNamespace') or '').rsplit('/', 1)[-1]
    if '/dpl/' in (root.get('targetNamespace') or ''): space = 'dpl'
    prefix = {'core': 'core', 'business': 'bus', 'direp': 'direp', 'countries': 'countries'}.get(space, space)
    for e in root.findall(XS + 'element'):
        if e.get('id'):
            by_id[os.path.basename(f), e.get('id')] = name = f"{prefix}:{e.get('name')}"
            known[name] = (e.get('type') or '', e.get(XBRLI + 'periodType') or '')
arcs = {}
for f in glob.glob(folder + '/**/*definition*.xml', recursive=True):
    for link in etree.parse(f, parser).getroot().iter(LINK + 'definitionLink'):
        role, names = link.get(XL + 'role'), {}
        for l in link.findall(LINK + 'loc'):
            file, _, i = l.get(XL + 'href').partition('#')
            names[l.get(XL + 'label')] = by_id.get((os.path.basename(file), i), i)
        for a in link.findall(LINK + 'definitionArc'):
            kind = a.get(XL + 'arcrole').rsplit('/', 1)[-1]
            arcs.setdefault(kind, {}).setdefault(role, []).append((names[a.get(XL + 'from')], names[a.get(XL + 'to')], a.get('{http://xbrl.org/2005/xbrldt}targetRole')))

def under(role, top):
    """Everything below a member, following the arcs from one part of the dictionary to the next."""
    seen, todo = [], [(top, role)]
    while todo:
        x, r = todo.pop(0)
        if (x, r) in seen: continue
        seen.append((x, r))
        todo += [(b, t or r) for a, b, t in arcs['domain-member'].get(r, []) if a == x]
    return [x for x, _ in seen]

def groupings(name):
    """The sets of groupings a name can be split by. One of them has to allow all of the groupings on a figure."""
    out = []
    for role, links in arcs['domain-member'].items():
        up, todo = set(), [name]
        while todo:
            x = todo.pop()
            for a, b, _ in links:
                if b == x and a not in up: up.add(a); todo.append(a)
        for a, cube, target in arcs['all'].get(role, []):
            if a in up | {name}: out.append(sorted({d for h, d, _ in arcs['hypercube-dimension'].get(target or role, []) if h == cube}))
    return [list(x) for x in sorted({tuple(o) for o in out})]

KINDS = {'monetary': 'money', 'shares': 'shares', 'pure': 'number', 'percent': 'number', 'decimal': 'number', 'nonNegativeDecimal': 'number', 'date': 'date', 'boolean': 'boolean', 'fixed': 'fixed', 'string': 'text'}
def kind(t):
    name = t.split(':')[-1].removesuffix('ItemType')
    if name not in KINDS: raise SystemExit(f'Say what {t} is.')
    return KINDS[name]

names = {n: {'kind': kind(known[n][0]), 'at': known[n][1], 'by': groupings(n)} for n in sorted(used)}
members = {}
for d in sorted({d for n in names.values() for g in n['by'] for d in g}):
    tops = [(b, t or r) for r, links in arcs['dimension-domain'].items() for a, b, t in links if a == d]
    all_of = sorted({m for b, r in tops for m in under(r, b)})
    usual = next((b for links in arcs['dimension-default'].values() for a, b, _ in links if a == d), None)
    members[d] = {'usual': usual, 'of': [m for m in all_of if m != usual and m in known and 'heading' not in known[m][0] and (not d.startswith('countries') or m.split(':')[-1] in ('EnglandWales', 'Scotland', 'NorthernIreland'))]}
wanted = {d for n in names.values() for g in n['by'] for d in g if any(d in open(p, encoding='utf8').read() for p in glob.glob(accounts + '/*.html'))}
for n in names.values(): n['by'] = [g for g in ([d for d in g if d in wanted] for g in n['by']) if g] or []
print('{\n "names": {\n' + ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k, v in names.items()) + '\n },\n "groupings": {\n' + ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k, v in members.items() if k in wanted) + '\n }\n}')
