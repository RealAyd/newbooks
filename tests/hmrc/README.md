# Checking messages for HMRC

`npm run check:hmrc` writes sample payroll reports the way NewBooks sends them, then checks them with HMRC's own files. It needs Python 3 with `lxml`. NewBooks' own code isn't used in the check, so a mistake there can't hide itself.

- The `.xsd` files are the layout of the envelope, the Full Payment Submission and the Employer Payment Summary for 2026 to 2027. The `.sch` files are the business rules HMRC applies to them.
- The `irmark-*.xml` files are HMRC's worked example of the mark that goes in each message.

They come from GOV.UK: [technical specifications for 2026 to 2027](https://www.gov.uk/government/publications/real-time-information-internet-submissions-2026-to-2027-technical-specifications), [generic technical specifications](https://www.gov.uk/government/publications/real-time-information-internet-submissions-generic-technical-specifications) and [IRmark for Gateway protocol services](https://www.gov.uk/government/publications/hmrc-irmark-for-gateway-protocol-services). They are Crown copyright and contain public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). HMRC has no part in NewBooks and hasn't checked it.
