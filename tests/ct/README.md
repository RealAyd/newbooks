# Checking tax computations

A tax computation goes to HMRC as a page that people read, in which the figures also carry names from HMRC's dictionary for computations (iXBRL). `samples.ts` holds made-up companies. `tests/workings.test.ts` checks what their computations say, and that they use no name HMRC doesn't print in its own documents.

`names.json` lists those names. They come from HMRC's "CT Computations Format" (November 2025), which is one of its [technical specifications for iXBRL](https://www.gov.uk/government/publications/corporation-tax-technical-specifications-xbrl-and-ixbrl), and from "Corporation Tax online service guidance: 1.6", which is with the [general specifications](https://www.gov.uk/government/publications/corporation-tax-generic-technical-specifications). To make the list again from newer editions, turn both into text and run:

```
pdftotext -layout format.pdf format.txt
pdftotext -layout guide.pdf guide.txt
python3 -I tests/ct/names.py format.txt guide.txt
```

## The dictionary itself

HMRC's dictionary (the CT computational taxonomy) couldn't be downloaded when this was written, because the part of its website that holds it was down. A name that HMRC prints may still be used in a way the dictionary doesn't allow, so no real tax return can be sent until somebody has checked. That is what `CT_DICTIONARY` in [`src/server/filing/workings.ts`](../../src/server/filing/workings.ts) is for: while it is empty, NewBooks prepares the return and offers it as files, and doesn't send it.

To finish it:

1. Get the dictionary from HMRC's list of [taxonomies it accepts](https://www.gov.uk/government/publications/taxonomies-accepted-by-hm-revenue-and-customs/taxonomies-accepted-by-hmrc), and unzip it.
2. Put the sample computations through [Arelle](https://arelle.org) with it, and settle whatever it finds: a name that isn't there, a figure for a day that should be for a period, or a grouping that has to be chosen.
3. Put its address and its namespace into `CT_DICTIONARY`.
4. Send a sample to HMRC's test service before sending anything real.
