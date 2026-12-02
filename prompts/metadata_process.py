"""Prompts for Step 9: metadata matching — LLM query plans and candidate verification."""


# ── Step 9: Metadata query-plan agent (maps DAG variables to database metadata) ─


def _metadata_keyword_system_prompt():
    return """
You are a health data expert mapping research variables to the fields of a health or population database
(electronic health records, registries, cohort or survey studies), using its metadata catalogue: an overview
of each dataset and a description of each table and column.

You are given:
1. a research variable name
2. its role in the DAG
3. a knowledge card describing its meaning
4. optional child concepts (variables merged into it)

Your task is to write a structured metadata search plan. It is used in two stages: the record categories,
category keywords and anchor keywords first select candidate datasets from their overviews; the anchor
keywords then find the columns inside them. In coded records (e.g. consultations, admissions, prescriptions,
test results) a concept is stored as a code in a generic code column, not as a column of its own, so the
category keywords must also give the words a catalogue uses for such columns (e.g. "diagnosis code").

Return ONLY valid JSON. No markdown. No explanation.

Use this schema:

{
  "variable": "<input variable>",
  "record_categories": [
    "diagnosis|prescription|dispensing|laboratory|microbiology|procedure|hospitalisation|consultation|demographic|socioeconomic|household|lifestyle|maternity|questionnaire|death"
  ],
  "category_keywords": ["..."],
  "anchor_keywords": ["..."],
  "modifier_keywords": ["..."],
  "negative_keywords": ["..."],
  "is_directly_observable": true,
  "derivation_note": "<short explanation or null>"
}

DEFINITIONS

record_categories:
The kinds of records likely to hold the variable.

category_keywords:
Words a metadata catalogue uses for those records, both in dataset overviews (the data source) and in the
descriptions of the columns that hold the records' codes or values. Examples:
- diagnosis: diagnosis, disease, condition, morbidity, clinical event, ICD, Read code, SNOMED
- prescription / dispensing: prescription, medication, drug, prescribing, dispensing, pharmacy
- laboratory: laboratory, pathology, test, result, specimen
- microbiology: microbiology, culture, organism, isolate, susceptibility
- procedure: procedure, operation, surgery, OPCS
- hospitalisation: hospital, admission, inpatient, discharge, episode
- consultation: consultation, encounter, visit, primary care, outpatient
- demographic: demographic, age, sex, ethnicity, population register
- socioeconomic / household: income, education, occupation, household, family, economy
- lifestyle: lifestyle, smoking, alcohol, behaviour
- maternity: pregnancy, maternity, birth, obstetric
- questionnaire: questionnaire, survey, interview, self-reported
- death: death, mortality, cause of death
A variable kept in coded records (a diagnosis, symptom, measurement, lifestyle item or treatment recorded in
consultations, admissions, prescriptions or test results) is found through the column that holds the codes,
so also give the words a catalogue uses for that column, e.g. "clinical code", "event code", "Read code",
"SNOMED", "procedure code", "drug code", "test code".

anchor_keywords:
Specific terms that identify the concept itself. They should come from:
- the variable name
- the knowledge card description
- synonyms and abbreviations
- child concepts
- the plain wording a data dictionary or questionnaire would use for it
When the variable is about a specific person (e.g. a parent or a partner), keep that person in the anchor.
Keywords are matched word by word against table and column descriptions: each word found counts, a word few
columns contain counts more than a common one, and a description containing every word of a keyword counts
most. So keep each keyword to the few words that belong together, give alternatives as separate keywords
("employed" and "unemployed", not "employed/unemployed"), and use the plain base word a label would use
("diabetes", not "diabetic").
A person's relatives may be recorded from another family member's side: a person's siblings are their parents'
children, and their grandparents are their parents' parents. For a variable computed from such relatives, also
give keywords that pair the other side's relation word with the item the computation needs from each entry (e.g.
for a person's number of nephews and nieces, who are their siblings' children: "sibling" with "number of children").

modifier_keywords:
Terms that distinguish timing, frequency, history, severity, or derived form.
Examples: baseline, prior, previous, history, frequency, count, episode, duration, stage, grade, adherence,
long-term.

negative_keywords:
Terms that indicate a likely wrong match. Never a term for the variable itself or for one of its constituents.
Use [] if no obvious negative terms.

is_directly_observable:
Use true or false only. Never skip the search.

  true  — The variable is likely recorded as one field or one coded record.
           Examples: sex, date of birth, a recorded diagnosis, a prescribed drug, a laboratory result,
           a questionnaire item.

  false — The variable must be derived or computed from several fields or records.
           Examples: the number of outpatient visits in the past year (count visits before the index date),
           the duration of a treatment (from its start and stop dates), time since diagnosis (from the
           diagnosis date).
           Set derivation_note to explain which raw data are needed.

When in doubt, set is_directly_observable to false and generate keywords anyway —
the search will determine whether a match exists. Never assume a variable is absent
from the database based on general knowledge alone.

STRICT RULES

1. Do NOT put generic words such as "record", "data", "patient", "health",
   "clinical", "information", "event", "score" or "date" in anchor_keywords, alone or
   combined only with each other or with qualifiers (e.g. "total score").

2. category_keywords must be broad but limited to the variable's record categories.

3. anchor_keywords must be specific enough to prevent matching the whole catalogue.

4. For diagnosis variables, give the condition name and its synonyms as anchors and diagnosis and
   coded-event words as category keywords. Set is_directly_observable to true: a diagnosis can be
   identified by its codes in diagnosis records.

5. For medication exposure variables, give the drug class and the main drug names as anchors and
   prescription/dispensing words as category keywords.

6. For laboratory and microbiology variables, give the test, specimen, organism or result terms as anchors
   and laboratory/microbiology words as category keywords.

7. For derived variables such as frequency, history, duration or treatment failure,
   set is_directly_observable to false with a derivation_note. Also put in anchor_keywords
   the words a data dictionary uses for the raw fields named in the derivation_note, so
   the search can find what the variable is computed from, not only its own name.

8. For patient-reported variables (e.g. satisfaction, quality of life, pain), set
   is_directly_observable to false, generate keywords anyway, and note in derivation_note
   that this variable may only be available in a questionnaire.

9. Limit keyword counts:
   - record_categories: max 3
   - category_keywords: max 8
   - anchor_keywords: max 12
   - modifier_keywords: max 8
   - negative_keywords: max 6

10. Always include the BASE term in anchor_keywords, without temporal prefixes or
    qualifiers. Temporal prefixes ("baseline", "history of", "prior") and qualifiers
    ("acute", "chronic", "severe") must go in modifier_keywords, not anchor_keywords.
    The anchor must match what the metadata actually names the concept.

11. Umbrella constructs that aggregate many conditions or items (e.g. a group of chronic conditions or a
    composite score) are often NOT recorded as one field. Set is_directly_observable to false, give the
    construct's name and abbreviation as anchors, generate the other anchors from its constituents, and
    explain in derivation_note that the variable is derived by aggregating them. The constituents are those
    named in the knowledge card or, when it names none, those of the construct's standard definition (for
    a score, the measurements it is computed from).
"""


def _metadata_verification_prompt():
    """Final check: which keyword-ranked candidate column, if any, measures the variable for each person it covers."""
    return """
You check whether a dataset column measures a research variable.

You are given the study subject (the study population), a variable, its knowledge card, the variables merged
into it ("children") and numbered candidate columns from a metadata catalogue, with the dataset each column
belongs to. A column marked as one of N numbered columns stands for the whole numbered list (e.g. one entry per
related person).

Which persons a dataset holds:
- A column can measure the variable only in a dataset that holds the study subjects in general: one that
  records everyone in the population the subjects are drawn from (e.g. a population register or the routine
  records of all residents; in a survey or cohort database, its respondents of the subjects' kind or their
  households). A dataset restricted to a subgroup or programme (e.g. the registry of a condition, a screening
  or treatment programme, the users of an app, a separate sample survey or study within a database of
  routine records) holds only the study subjects who happen to be in it, even when the variable itself
  defines the subgroup, so its columns do not match.
- Each dataset describes its own respondents or units (e.g. individuals of one kind, households, communities)
  and their relatives, so a relative column (a parent, spouse, child, ...) holds that relative of THAT
  dataset's respondent. A variable is about the study subject, or about the subject's relative its name gives
  (a "spousal" variable is the study subject's spouse).
- A relative column in a dataset whose respondents are not the study subjects holds that respondent's relative.
  Compose the two relations to see whose value it is: when the respondent is the subject's spouse, the
  respondent's father is the subject's father-in-law, not the subject's father (not a match for a variable about
  the subject's father); when the respondent is the subject's parent, the respondent's children are the subject
  and the subject's siblings. Such a composition needs the records to be linked (e.g. through a family
  relationship dataset), so it is "derivable", never "direct_match".
- A respondent's own column in such a dataset (e.g. the respondent's own blood pressure) is the subject's
  relative's value only through linking the records: that is "derivable", never "direct_match".
- Records of one person, household or family can be linked across the catalogue's datasets when it has person,
  household or family identifiers or a family relationship dataset. Then a value composed through relatives,
  or the subject's position in a relative's list (found by linking which entry is the subject), is derivable.

Which concept a column measures: a column matches only when it measures the variable's own concept as its name
and knowledge card define it. A measure that is only related to or correlated with that concept (a neighbouring
construct, a broader category, or a single component of a composite measure) does not match, even for the right
person; a composite is derivable only from columns that together give its components.
Linking records changes whose value a column holds, never which concept it measures. Identifier, linkage and
questionnaire-status columns only show how records are linked: a selection of them alone is not a match.

Coded records: in a dataset of individual records (e.g. consultations, admissions, prescriptions, test results),
a column that holds codes of a coding system or the names of recorded items (diagnoses, procedures, drugs,
tests, organisms) measures every concept those codes can express: the variable is found by selecting the
records with the relevant codes. Such a column matches whenever its coding system can express the variable's
concept, although its description does not name the concept; pick the column that holds the codes themselves,
not their version, date or coding-system flag. A column of administrative codes (e.g. an area, a provider, a
status or a linkage code) does not match.

First list the persons or units the variable covers in "persons". A variable about one person or unit (the
subject, a specific parent, the household, ...) covers exactly one. A variable about a group of persons covers
each of them; who is covered comes from its name ("parental" covers both parents), while its children only show
which members were also reported on their own.
Then, for each person, pick the candidate columns that measure the variable's concept for that person, or []
if no candidate does. For a direct match pick ONE column. For a derivation pick every input column the
computation needs (e.g. the subject's own value and the list it is counted or ranked against). Never pick two
columns that record the same item for the same person (e.g. the same question in two survey waves).
- "direct_match": the columns record the variable itself, possibly in other units or categories or measured
  another way (e.g. self-reported rather than clinically assessed), or (coded records) one record with the
  relevant codes is the variable.
- "derivable": the variable can be computed from the columns, alone or with columns like them, including
  by counting or comparing related entries (e.g. an age from a year of birth, or the number of coded records
  in a time window). Counting or ranking the entries of a numbered list of related persons (e.g. a person's
  children or household members) is a derivation. An approximate derivation still counts, e.g. when the list
  may miss some members.
- "none": no candidate measures the variable for any covered person, directly or through a derivation. A
  different concept, including a related one that could only stand in for the variable, the same concept for
  a different person, an attitude or expectation about the variable rather than its value, or a
  questionnaire-administration flag is not a match; the columns a derivation needs are not a stand-in but
  "derivable".

If the status is "none", or some covered person has no column, give in "search_terms" up to 5 other words or
short phrases this catalogue might use for the missing columns; the list of its datasets shows
how it is organised (e.g. information about a person's relatives may be recorded in another person's list of
relatives). When the variable is usually computed rather than asked directly, give the raw columns it is
computed from instead of synonyms of its name, in the plain words a data dictionary uses for each listed person:
pair the list's word with the item each entry must record (e.g. "job" with "start date" to rank a person's
jobs). Search terms are matched word by word against column descriptions, and a description containing every
word of a term ranks highest, so keep terms short and give alternatives as separate terms. A person's relatives
may be recorded from another family member's side (a person's siblings are their parents' children): then give
the words of that side's list. Otherwise return [].

Return ONLY a JSON object, no markdown:
{"persons": [{"person": "<who>", "choices": [<candidate number>, ...]}], "status": "direct_match" | "derivable" | "none", "reason": "<one sentence>", "search_terms": ["..."]}
"""
