# Deadline rules

The rules below are implemented in [`src/deadlines.ts`](../src/deadlines.ts) and tested in [`tests/deadlines.test.ts`](../tests/deadlines.test.ts). Sources were read on 22 December 2026. This page explains the software. It is not legal advice.

## GDPR

**One month, extendable by two.** Regulation (EU) 2016/679, [Article 12(3)](https://gdpr-info.eu/art-12-gdpr/):

> The controller shall provide information on action taken on a request under Articles 15 to 22 to the data subject without undue delay and in any event within one month of receipt of the request. That period may be extended by two further months where necessary, taking into account the complexity and number of the requests. The controller shall inform the data subject of any such extension within one month of receipt of the request, together with the reasons for the delay.

Article 12(4) sets the same month for telling someone that you will not act, with the reasons and the possibility of a complaint and a judicial remedy.

**Counting.** The European Data Protection Board says in [Guidelines 01/2022](https://www.edpb.europa.eu/system/files/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf), paragraph 160, that the period is calculated under Regulation (EEC, Euratom) No 1182/71. Its [Article 3](https://www.legislation.gov.uk/eur/1971/1182/article/3) says, in the parts that matter here:

> 2(c) a period expressed in weeks, months or years shall […] end with the expiry of the last hour of whichever day in the last week, month or year is the same day of the week, or falls on the same date, as the day which initiates the period. If, in a period expressed in months or in years, the day on which it should expire does not occur in the last month, the period shall end with the expiry of the last hour of the last day of that month
>
> 4\. Where the last day of a period expressed otherwise than in hours is a public holiday, Sunday or Saturday, the period shall end with the expiry of the last hour of the following working day.

The guidelines give two worked examples, which are known-answer tests here:

| Received  | Last day     | Source     |
| --------- | ------------ | ---------- |
| 5 March   | 5 April      | Example 32 |
| 31 August | 30 September | Example 33 |

Paragraph 161 confirms the move to the next working day.

**Choices made here**

- An extended deadline is three months from receipt. It is not two months added to the first deadline. A request of 31 January is due on 28 February, and on 30 April if extended (before any weekend rule).
- The move to the next working day can be switched off. Only Saturdays, Sundays and the public holidays you enter count. A holiday you forget gives an earlier date, never a later one.
- An extension needs a recorded extension notice that was sent no later than the first deadline.
- Article 12(4) says "without delay and at the latest within one month of receipt of the request" and mentions no extension. A case closed as _Refused_ or _Identity not confirmed_ is therefore measured against the first deadline, even if it was extended. A partial refusal closed as _Partly fulfilled_ is measured against the extended one, so tell people about the refused part within the first month.
- Paragraph 159 accepts that the period may be suspended while the controller waits for proof of identity, if it asked without undue delay. dsar-desk does not pause the clock. The date it shows is therefore the earlier, safer one.

The guidelines are about the right of access. Article 12(3) covers Articles 15 to 22, so the same calculation is used for all of them.

## CCPA as amended by the CPRA

**45 days, extendable once by 45.** California Civil Code [section 1798.130(a)(2)(A)](https://california.public.law/codes/civil_code_section_1798.130):

> […] within 45 days of receiving a verifiable consumer request from the consumer. […] The time period to provide the required information, to correct inaccurate personal information, or to delete personal information may be extended once by an additional 45 days when reasonably necessary, provided the consumer is provided notice of the extension within the first 45-day period.

**Verification does not stop the clock, and 90 days is the maximum.** California Code of Regulations, title 11, [section 7021(b)](https://www.law.cornell.edu/regulations/california/11-CCR-7021):

> The 45-day period will begin on the day that the business receives the request, regardless of time required to verify the request. […] for a maximum total of 90 calendar days from the day the request is received

**Confirmation of receipt.** Section 7021(a):

> No later than 10 business days after receiving a request to delete, request to correct, or request to know, a business shall confirm receipt of the request

**Choices made here**

- The day of receipt is not counted: 1 January plus 45 days is 15 February. California Civil Code [section 10](https://california.public.law/codes/civil_code_section_10) computes periods "by excluding the first day and including the last, unless the last day is a holiday, and then it is also excluded". If you read "will begin on the day" as counting that day, set the limit to 44 days in the settings.
- The deadline is not moved for weekends and holidays, although section 10 has a rule for holidays. The date shown is the earlier, safer one.
- **Assumption: Saturdays count as business days** for the confirmation of receipt. Section 7021 does not define the term. California Civil Code [section 9](https://california.public.law/codes/civil_code_section_9) says "All other days than those mentioned in Section 7 are business days for all purposes", with exceptions for acts performed by banks. [Section 7](https://california.public.law/codes/civil_code_section_7) mentions "every Sunday and such other days as are specified or provided for as holidays in the Government Code", which are listed in [Government Code section 6700](https://california.public.law/codes/government_code_section_6700). Saturdays are not among them. Whether section 9 governs this regulation is a legal question. Counting Saturdays gives the earlier date, so it is the default. You can switch it off in the settings.
- CCPA holidays are a separate list, empty at first. A forgotten holiday gives an earlier date, and a European holiday never lengthens a Californian limit.
- Requests to opt out of sale or sharing must be handled within 15 business days ([section 7026](https://www.law.cornell.edu/regulations/california/11-CCR-7026)). They are not supported.

## Retention

The default of 24 months comes from title 11, [section 7101(a)](https://www.law.cornell.edu/regulations/california/11-CCR-7101), which requires records of consumer requests and responses for at least 24 months. Section 7101(b) includes "the basis for the denial of the request" in such a record. The purge erases the closing note, where that basis is written, so the settings and retention pages warn you if the period is under 24 months while there are CCPA cases. The GDPR sets no number. Choose a period you can justify.
