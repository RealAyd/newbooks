# Checking yearly accounts

Yearly accounts are written as a page that people read and sign, in which every figure also carries its name from the Financial Reporting Council's dictionary (iXBRL). `tests/yearly-pages.test.ts` goes through sample accounts and checks that each name exists, that it holds the right kind of thing for the right day or period, and that nothing is said in two different ways.

`dictionary.json` holds the part of the [FRC's 2026 dictionary](https://www.frc.org.uk/library/standards-codes-policy/accounting-and-reporting/frc-taxonomies/) those tests need. When the accounts start using another name, or move to the next year's dictionary, make it again:

```
npx tsx tests/accounts/write.mts .data/accounts
python3 -I tests/accounts/dictionary.py <the dictionary's folder> .data/accounts src/server/filing/detail.ts > tests/accounts/dictionary.json
```

The tests know nothing of HMRC's own rules for accounts. [Arelle](https://arelle.org) does: with its `validate/UK` plug-in it reads the sample pages against the whole dictionary and HMRC's joint filing rules. It isn't part of the automatic checks, because it takes about fifteen seconds a page and needs the dictionary downloaded. Run it whenever the pages change:

```
arelleCmdLine --plugins 'inlineXbrlDocumentSet|validate/UK' --disclosureSystem hmrc --ukAuthority hmrc --validate --file "$PWD/.data/accounts/small-members.html"
```

It has something to say about two of the samples, and both are as they should be. A draft has no signature. And a company that owes more than it owns has negative totals, which the plug-in would like the dictionary's own label to mention.
