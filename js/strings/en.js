// English strings. Keys match data-i18n / data-i18n-html / data-i18n-attr in
// index.html. Copy budget (references/visual-system.md): heading <= 12 words
// and <= 2 lines at 1280px; body <= two short sentences. Headings hold ONE
// <em class="accent"> phrase. British spelling, no exclamation marks, no
// dashes as sentence punctuation. Glossary of plain wordings: docs/brief.md 2.9.
// The two headings with numbers (evidence, variables) use values verified
// against js/data/sda.js (walkthrough.funnel / walkthrough.variables).
export default {
  'meta.title': 'Study Design Agents (SDA) | From a research question to an observational study design',
  'meta.description': 'Study Design Agents (SDA) read the medical literature, map cause and effect, and turn a health question into a checked list of the data a study needs.',
  'meta.ogTitle': 'Study Design Agents (SDA)',
  'meta.ogImageAlt': 'Study Design Agents: from a health question to a study design, with the evidence attached',

  'a11y.skip': 'Skip to content',

  'nav.label': 'Primary',
  'nav.home': 'Back to top',
  'nav.brand': 'Study Design Agents',
  'nav.why': 'Why it matters',
  'nav.how': 'How it works',
  'nav.run': 'A real run',
  'nav.results': 'Results',
  'nav.team': 'Team',
  'nav.menuOpen': 'Open menu',
  'nav.menuClose': 'Close menu',
  'nav.langLabel': 'Language: English. Switch to Simplified Chinese',

  'motion.reduce': 'Reduce motion',
  'theme.light': 'Light theme', // toggle label; aria-pressed carries the state

  'rail.label': 'Panels',
  'rail.goTo': 'Go to',
  'team.logoEdinburgh': 'The University of Edinburgh',
  'team.logoChai': 'CHAI Hub: Causality in Healthcare AI',
  'flow.prev': 'Previous step',
  'flow.next': 'Next step',
  'flow.step': 'Step {n} of {count}',
  'panel.top': 'Overview',
  'panel.question': 'The question',
  'panel.why': 'Why it matters',
  'panel.pipeline': 'How it works',
  'panel.ask': 'Run 1 · the question',
  'panel.evidence': 'Run 2 · the papers',
  'panel.variables': 'Run 3 · the variables',
  'panel.graph': 'Run 4 · the graph',
  'panel.design': 'Run 5 · the list',
  'panel.results': 'Results',
  'panel.ablation': 'Why each part matters',
  'panel.control': 'Human in the loop',
  'panel.team': 'Team',
  'panel.references': 'Sources',

  'cta.nav': 'Code on GitHub',
  'cta.primary': 'View the code on GitHub',
  'cta.primaryAria': 'View the code on GitHub (opens in a new tab)',
  'cta.run': 'Watch a real run',

  'hero.eyebrow': 'Research paper · open-source code',
  'hero.title': 'From a health question to a study design, <em class="accent">with the evidence attached</em>',
  'hero.sub': 'Study Design Agents (SDA) is a team of AI agents that reads the medical literature, maps cause and effect, and lists the patient data a study needs, before anyone opens a single record.',
  'hero.byline': 'Junyu Yan†, Feng Chen†*, Yuyang Xue, Stella Prizeman-Green, Robert Cronshaw, Rishi Ramessur, Damian Machlanski, Junyi Gao, Bruce Guthrie, Ewen M Harrison, Sotirios A Tsaftaris · University of Edinburgh',
  'hero.hint': 'Scroll or press ↓',
  'hero.scroll': 'Scroll',

  'question.eyebrow': 'The question',
  'question.text': 'Does this treatment <em class="accent">really</em> cause that result?',
  'question.body': 'Health records can tell us, but only if we compare like with like. That depends on which patient details the study takes into account.',
  'question.casesLabel': 'Three real questions SDA has worked on',
  'question.caseA': 'Do antibiotics taken to prevent repeat urine infections lead to resistance?',
  'question.caseB': 'Does breastfeeding for longer help children think better as they grow up?',
  'question.caseC': 'Does giving blood more freely in intensive care save more lives?',
  'question.fullLabel': 'In full',
  'question.full': 'Observational studies estimate how exposures affect health from routinely collected data. Many databases are access-controlled, so investigators must justify the variables they need before they get access. Finding a causally informed, minimal variable set and mapping it onto a database is slow, manual work that needs a lot of expertise.',

  'why.eyebrow': 'Why it matters',
  'why.heading': 'Leave one thing out, and the answer <em class="accent">can flip</em>',
  'why.body': 'Too few details and the comparison is unfair. Too many and you add bias, and make patients easier to identify.',
  'why.summary': 'Illustration: does a blood-pressure drug lower the risk of stroke? Age affects both who gets the drug and who has a stroke, so it must be accounted for. Blood pressure after treatment is part of how the drug works, so it must be left out. The right list is short: age in, blood pressure after treatment out.',

  'pipeline.eyebrow': 'How it works',
  'pipeline.heading': 'Four jobs a research team does by hand, <em class="accent">done by agents</em>',
  'pipeline.body': 'You type a question and name a database. Every stage saves its work as a file you can open.',
  'pipeline.summary': 'Four stages run left to right. One: understand the question, check it is about cause and effect, and name who is studied, the treatment and the result. Two: search PubMed two ways, with two reviewer agents screening every paper. Three: pull the variables out of each study and link them into a cause-and-effect graph. Four: take the shortest list that keeps the comparison fair and check each item against the database\'s catalogue. A person can pause at five checkpoints, edit the saved file and carry on.',
  'pipeline.chip1': 'Based on published studies',
  'pipeline.chip2': 'Built on cause and effect',
  'pipeline.chip3': 'Checked against the database',
  'pipeline.chip4': 'Open to edit',
  'honesty.edit': 'A human can pause and edit after every step.',

  'ask.eyebrow': 'A real run · 1 of 5',
  'ask.heading': 'It starts with <em class="accent">one sentence</em>',
  'ask.body': 'What follows is one published run from the repository. The target database is the SAIL Databank.',
  'ask.summary': 'The run starts from one typed question about prophylactic antibiotic use and antibiotic resistance in women with recurrent urinary tract infections. SDA first checks that it asks whether one thing causes another, then splits it into who is studied, the treatment and the result.',

  'evidence.eyebrow': 'A real run · 2 of 5',
  'evidence.heading': '2,457 papers in, <em class="accent">18 studies</em> out',
  'evidence.body': 'Two reviewer agents read every abstract, then every full text they can get.',
  'evidence.summary': 'A PubMed search found 2,457 papers. Two reviewer agents screened every abstract, then read every full text that could be found, and 18 studies were kept. Each paper keeps the reviewers\' reasons in a table you can audit.',

  'variables.eyebrow': 'A real run · 3 of 5',
  'variables.heading': '355 mentions, grouped into <em class="accent">48 nodes</em>',
  'variables.body': 'Different papers name the same thing differently. SDA writes a short definition for each and merges the ones that mean the same.',
  'variables.summary': 'SDA pulled 355 variable mentions out of the 18 studies, merged the ones with the same meaning and grouped related ones under 48 broader nodes. Each node keeps a short definition and the studies it was found in.',

  'graph.eyebrow': 'A real run · 4 of 5',
  'graph.heading': 'Agents debate <em class="accent">what affects what</em>',
  'graph.body': 'A team of expert agents proposes and reviews every arrow, several times over. An arrow stays only if most rounds agree.',
  'graph.summary': 'The real cause-and-effect graph from the published run: the treatment on the left, the result on the right and the other nodes between them. Expert agents propose arrows from causes to effects over several rounds, and an arrow stays only if most rounds agree. The graph then shows which nodes must be accounted for.',

  'design.eyebrow': 'A real run · 5 of 5',
  'design.heading': 'A short list, <em class="accent">checked against the database</em>',
  'design.body': 'The result is the list a researcher would put in a data-access application.',
  'design.summary': 'The final list has 18 variables: things that affect both the treatment and the result, plus things that decide who is in the study. Each one was looked up in the SAIL Databank catalogue and all were found, though one had to be worked out from other fields. A published study on the same question chose 14 variables, and this run found 11 of them.',

  'results.eyebrow': 'Results',
  'results.heading': 'Closer to human designs than <em class="accent">asking the AI directly</em>',
  'results.body': 'Three questions, three databases, five runs each. The score is the overlap with the list human researchers chose, from 0 to 1.',
  'results.summary': 'Three case studies: preventive antibiotics and resistance, breastfeeding and thinking skills, and blood transfusion in intensive care. In each one, SDA\'s list overlapped more with the list human researchers chose than the same AI model asked directly. Ethnicity is on all three human lists: SDA found it in almost every run, the direct prompt in none.',
  'results.fine': 'Human lists are a yardstick, not ground truth: other valid lists can exist.',

  'ablation.eyebrow': 'Why each part matters',
  'ablation.heading': 'Take a part away and <em class="accent">the list gets worse</em>',
  'ablation.body': 'We reran everything with one part removed at a time.',
  'ablation.summary': 'Four versions are compared on the three case studies: the AI model asked directly, the same model handed the same papers, SDA without the cause-and-effect graph, and SDA. Handed the papers alone, the model still misses variables the human lists contain. Without the graph, SDA\'s list grows far longer than the human list. Full SDA has the highest overlap in every case study.',

  'control.eyebrow': 'Human in the loop',
  'control.heading': 'Every step is a file <em class="accent">you can edit</em>',
  'control.body': 'Run it start to finish, or pause at five checkpoints. Your edits carry into everything after.',
  'control.summary': 'SDA can pause at five checkpoints: after splitting the question into who, treatment and result, after choosing the papers, after building the nodes, after drawing the arrows, and at the final list. An expert opens the saved file, edits it, and the later steps are rebuilt from the edited version.',

  'team.eyebrow': 'The team',
  'team.heading': '<em class="accent">Authors</em> and affiliations',
  'team.aff1': 'Institute for Imaging, Data and Communications (IDCOM), School of Engineering, University of Edinburgh',
  'team.aff2': 'Causality in Healthcare AI (CHAI) Hub, Edinburgh',
  'team.aff3': 'Advanced Care Research Centre, University of Edinburgh',
  'team.aff4': 'Centre for Medical Informatics, University of Edinburgh',
  'team.aff5': 'School of Informatics, University of Edinburgh',
  'team.equal': '† Equal contribution',
  'team.corr': '* Correspondence: Feng Chen',
  'team.cmdNote': 'Then type your research question',

  'refs.heading': 'Sources',
  'refs.code': 'Code and published results: <a class="link link--inline" href="https://github.com/vios-s/StudyDesignAgent" target="_blank" rel="noopener">github.com/vios-s/StudyDesignAgent</a>',
  'refs.databases': 'Databases named on this page: SAIL Databank; China Family Panel Studies (CFPS); DataLoch',
  'refs.tools': 'Tools SDA calls: PubMed, MeSH, UMLS, tigramite',

  'footer.disclaimer': 'Project page for research software from the University of Edinburgh.',
  'footer.top': 'Back to top',

  'img.hero': 'Illustration: a stack of printed article pages, a small pin-and-thread network model and a clipboard with a column of ticks',
  'img.question': 'Illustration: a level balance scale holding two matching stacks of folders',
};
