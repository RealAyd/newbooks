# Checking messages for Companies House

`npm run check:house` writes sample accounts filings the way NewBooks sends them, adds every message the tests really sent to the stand-in, and checks them all with Companies House's own files. It needs Python 3 with `lxml`. NewBooks' own code isn't used in the check, so a mistake there can't hide itself.

- `Egov_ch-v2-0.xsd` is the layout of the envelope round every message.
- `forms/FormSubmission-v2-11.xsd` is the layout of a filing, which is what carries a set of accounts.
- `forms/GetSubmissionStatus-v2-9.xsd` is the layout of the question that asks what became of a filing, and of the answer. It uses `baseTypes-v3-4.xsd` and the files in `vocabularies`.

They come from [Companies House's list of schemas](http://xmlgw.companieshouse.gov.uk/SchemaStatus), fetched on 26 December 2026. The rules that are only in words come from its [technical interface specification](https://www.gov.uk/government/publications/technical-interface-specifications-for-companies-house-software) and its [notes for software developers](https://www.gov.uk/guidance/important-information-for-software-developers-read-first), and `check.py` says which it checks.

What this can't show is whether Companies House takes the messages. That needs a test account, which Companies House gives to whoever writes the software, and then its own review of what was sent. [docs/connections.md](../../docs/connections.md) says how to ask for one.

Two things were settled by reading and still have to be confirmed there:

- The class of the message is `Accounts`, as in the example of an accounts filing on Companies House's own site. The list of classes in the specification writes `AA` for accounts, which is the name of the paper form.
- Whether the accounts page inside passes Companies House's checks is a separate question. The pages NewBooks makes pass the XBRL checker described in [tests/accounts](../accounts/README.md), with Companies House's rules switched on.
