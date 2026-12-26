"""
Checks messages for Companies House with Companies House's own files: the layout of its envelope, of a filing and of a question about one.
It also checks the few rules its specification puts in words about accounts. Everything here is worked out without NewBooks' code.
Run it with `npm run check:house`.

    python3 check.py <folder of messages>

A message whose name starts with "bad" is there to show that the checks are really made, and has to be found wrong.
"""
import base64, pathlib, re, sys
from lxml import etree

HERE = pathlib.Path(__file__).parent
GOV = 'http://www.govtalk.gov.uk/CM/envelope'
FORMS, STATUS = 'http://xmlgw.companieshouse.gov.uk/Header', 'http://xmlgw.companieshouse.gov.uk'
SAFE = etree.XMLParser(resolve_entities=False, no_network=True, remove_blank_text=False)
MD5 = re.compile(r'^[0-9a-f]{32}$')


def schema(name):
    return etree.XMLSchema(etree.parse(str(HERE / name), etree.XMLParser(no_network=True)))


def alone(node):
    """One element as a document of its own, so that a layout can be asked about it."""
    return etree.ElementTree(etree.fromstring(etree.tostring(node), SAFE))


def accounts(form, test):
    """What the specification says in words about accounts: sections 1 and 2 of the accounts specification, and the notes for developers."""
    faults, get = [], lambda k: (form.findtext(f'{{{FORMS}}}FormHeader/{{{FORMS}}}{k}') or '').strip()
    if get('FormIdentifier') != 'Accounts':
        faults.append(f'the form is called {get("FormIdentifier")!r}, and accounts are called Accounts')
    if test and get('PackageReference') != '0012':
        faults.append('a test filing has to carry package reference 0012')
    if not test and get('PackageReference') == '0012':
        faults.append('package reference 0012 is only for the test service')
    if not re.fullmatch(r'[A-Z0-9*]{6}', get('CompanyAuthenticationCode')):
        faults.append('the company authentication code is six letters and digits')
    docs = form.findall(f'{{{FORMS}}}Document')
    if len(docs) != 1:
        return faults + [f'accounts go as one document, and there are {len(docs)}']
    doc = docs[0]
    if (doc.findtext(f'{{{FORMS}}}ContentType'), doc.findtext(f'{{{FORMS}}}Category')) != ('application/xml', 'ACCOUNTS'):
        faults.append('the document has to be application/xml in the category ACCOUNTS')
    page = base64.b64decode(doc.findtext(f'{{{FORMS}}}Data') or '', validate=True)
    if not page.startswith(b'<?xml version="1.0"?>\n'):
        faults.append('the first line of the accounts has to be <?xml version="1.0"?> exactly')
    try:
        root = etree.fromstring(page, SAFE)
    except etree.XMLSyntaxError as e:
        return faults + [f'the accounts are not well-formed XML: {e}']
    if root.tag != '{http://www.w3.org/1999/xhtml}html':
        faults.append('the accounts have to be an XHTML page')
    inside = [(e.text or '').strip() for e in root.iter('{http://www.xbrl.org/2013/inlineXBRL}nonNumeric') if (e.get('name') or '').endswith(':UKCompaniesHouseRegisteredNumber')]
    kind, number = get('CompanyType'), get('CompanyNumber')
    ought = (kind if kind in ('SC', 'NI', 'R') else '') + number.zfill(8 - (len(kind) if kind in ('SC', 'NI', 'R') else 0))
    if inside != [ought]:
        faults.append(f'the form is for company {ought}, and the accounts say {inside}')
    return faults


def main():
    folder = pathlib.Path(sys.argv[1])
    envelope, layouts, bad, seen, last = schema('Egov_ch-v2-0.xsd'), {FORMS: schema('forms/FormSubmission-v2-11.xsd'), STATUS: schema('forms/GetSubmissionStatus-v2-9.xsd')}, 0, 0, 0
    for f in sorted(folder.glob('*.xml')):
        seen += 1
        doc, faults = etree.parse(str(f), SAFE), []
        root = doc.getroot()
        if not envelope.validate(doc):
            faults += [f'envelope, line {e.line}: {e.message}' for e in envelope.error_log]
        details = root.find(f'{{{GOV}}}Header/{{{GOV}}}MessageDetails')
        text = lambda path: (root.findtext('/'.join(f'{{{GOV}}}{p}' for p in path.split('/'))) or '').strip()
        cls, transaction, test = text('Header/MessageDetails/Class'), text('Header/MessageDetails/TransactionID'), text('Header/MessageDetails/GatewayTest') == '1'
        if details is None or text('Header/MessageDetails/Qualifier') != 'request':
            faults.append('a message to Companies House is a request')
        # Companies House wants each number to be greater than the last. Digits alone are greater however they are compared.
        if not re.fullmatch(r'\d{1,32}', transaction):
            faults.append(f'the transaction number {transaction!r} is not digits')
        elif f.name.startswith('sent-'):
            if int(transaction) <= last:
                faults.append(f'the transaction number {transaction} is not greater than the one before it')
            last = int(transaction)
        who = 'Header/SenderDetails/IDAuthentication/'
        if not MD5.match(text(who + 'SenderID')) or not MD5.match(text(who + 'Authentication/Value')) or text(who + 'Authentication/Method') != 'clear':
            faults.append('the presenter ID and code go as MD5 hashes in small letters, with the method "clear"')
        body = root.find(f'{{{GOV}}}Body')
        inner = body[0] if body is not None and len(body) == 1 else None
        if inner is None:
            faults.append('the body has to hold one thing')
        else:
            space = etree.QName(inner).namespace
            if space not in layouts:
                faults.append(f'no layout is held for {space}')
            elif not layouts[space].validate(alone(inner)):
                faults += [f'layout: {e.message}' for e in layouts[space].error_log]
            wanted = {'FormSubmission': 'Accounts', 'GetSubmissionStatus': 'GetSubmissionStatus'}.get(etree.QName(inner).localname)
            if cls != wanted:
                faults.append(f'the class is {cls!r}, and for this it is {wanted!r}')
            if space == FORMS and not any(x.startswith('layout') for x in faults):
                faults += accounts(inner, test)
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
