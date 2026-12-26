"""
Checks messages for HMRC with HMRC's own files: the layout of the envelope and of each report or return, the business rules, and the IRmark.
Everything here is worked out without NewBooks' code. Run it with `npm run check:hmrc`.

    python3 check.py <folder of messages> <the day to check them as, YYYY-MM-DD>

A message with a day in its name, such as sent-2026-11-20-001.xml, is checked as if it were that day.
"""
import base64, hashlib, pathlib, re, sys
from lxml import etree, isoschematron

HERE = pathlib.Path(__file__).parent
GOV = 'http://www.govtalk.gov.uk/CM/envelope'
SAFE = etree.XMLParser(resolve_entities=False, no_network=True, remove_blank_text=False)


def local(uri):
    return uri.rsplit('/', 1)[-1]


class Nothing(etree.Resolver):
    """The envelope refers to the W3C's schema for signatures, which nothing here uses."""
    def resolve(self, url, pubid, context):
        if 'xmldsig' in url:
            return self.resolve_string('<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="http://www.w3.org/2000/09/xmldsig#" elementFormDefault="qualified"><xsd:element name="Signature"/></xsd:schema>', context)


def schema(name):
    parser = etree.XMLParser(no_network=True)
    parser.resolvers.add(Nothing())
    return etree.XMLSchema(etree.parse(str(HERE / name), parser))


SCH = 'http://purl.oclc.org/dsdl/schematron'


class Rules:
    """HMRC's business rules for one kind of message. They are made ready once, and can then be asked as if it were any day."""
    def __init__(self, name):
        text = (HERE / name).read_text('utf-8')
        if left := set(re.findall(r'\bdate:[a-z-]+\(\s*\)', text)) - {'date:date()', 'date:year()'}:
            raise SystemExit(f'{name} asks for the time in a way that this check does not know: {left}')
        # HMRC's rules ask the computer for today's date. Here the day is handed to them instead, so the answer is the same every time.
        root = etree.fromstring(text.replace('date:date()', '$today').replace('date:year()', 'substring($today, 1, 4)').encode('utf-8'))
        root.find(f'{{{SCH}}}pattern').addprevious(etree.Element(f'{{{SCH}}}let', name='today', value="'1970-01-01'"))
        made = isoschematron.Schematron(root, store_xslt=True).validator_xslt
        if not made.xpath("/*/*[local-name() = 'param' and @name = 'today']"):
            raise SystemExit(f'{name} could not be given the day to check as.')
        self.ask = etree.XSLT(made)

    def broken(self, doc, day):
        return [broken(x) for x in self.ask(doc, today=etree.XSLT.strparam(day)).iter('{http://purl.oclc.org/dsdl/svrl}failed-assert')]


def mark(body):
    """The IRmark, worked out from the XML alone: SHA-1 of the body in canonical form, without the mark itself."""
    copy = etree.fromstring(etree.tostring(body), SAFE)
    for x in copy.iter('{*}IRmark'):
        x.getparent().remove(x)
    return base64.b64encode(hashlib.sha1(etree.tostring(copy, method='c14n')).digest()).decode()


def broken(x):
    """What one of HMRC's rules says is wrong, and where."""
    where = re.sub(r"\*\[local-name\(\)='([^']+)' and namespace-uri\(\)='[^']+'\]", r'\1', x.get('location') or '')
    return f'{" ".join(x.findtext("{*}text", "").split())} at {where.split("/IRenvelope")[-1]}'


def main():
    folder, day = pathlib.Path(sys.argv[1]), sys.argv[2]
    envelope, known, held, bad, seen = schema('envelope-v2-0-HMRC.xsd'), {}, {}, 0, 0
    # The company tax return has two sets of rules: the ones HMRC applies now, and the ones it has said it will apply from 6 April 2027.
    for kind, since in (('FullPaymentSubmission-2027-v1-0', ''), ('EmployerPaymentSummary-2027-v1-0', ''), ('CT-2014-v1-994', ''), ('CT-2014-v1-995', '2027-04-06')):
        x = etree.parse(str(HERE / f'{kind}.xsd')).getroot()
        known.setdefault(x.get('targetNamespace'), []).append((since, schema(f'{kind}.xsd'), kind))
    for f in sorted(folder.glob('*.xml')):
        seen += 1
        doc, faults = etree.parse(str(f), SAFE), []
        body = doc.getroot().find(f'{{{GOV}}}Body')
        if not envelope.validate(doc):
            faults += [f'envelope, line {e.line}: {e.message}' for e in envelope.error_log]
        report = body[0] if body is not None and len(body) else None
        if report is not None:
            space = etree.QName(report).namespace
            if space not in known:
                faults.append(f'no rules are held for {space}')
            else:
                when = m.group() if (m := re.search(r'\d{4}-\d\d-\d\d', f.name)) else day
                _, layout, kind = [v for v in known[space] if v[0] <= when][-1]
                if kind not in held:
                    held[kind] = Rules(f'{kind}.sch')
                if not layout.validate(etree.ElementTree(etree.fromstring(etree.tostring(report), SAFE))):
                    faults += [f'layout: {e.message}' for e in layout.error_log]
                faults += [f'rule: {x}' for x in held[kind].broken(doc, when)]
                if (sent := report.findtext('.//{*}IRmark')) != (ought := mark(body)):
                    faults.append(f'the IRmark is {sent}, and ought to be {ought}')
        # A message whose name starts with "bad" is there to show that the rules are really being checked.
        meant = f.name.startswith('bad')
        if meant and not faults:
            faults = ['nothing was found wrong with this one, and something should have been']
        elif meant:
            print(f'refused, as it should be: {f.name}: {faults[0][:200]}')
            continue
        if faults:
            bad += 1
            print(f'WRONG {f.name}', *(f'    {x[:500]}' for x in faults[:12]), sep='\n')
    print(f'{seen} messages checked, {bad} wrong')
    return 1 if bad or not seen else 0


if __name__ == '__main__':
    sys.exit(main())
