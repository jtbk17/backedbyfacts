// Skill aliases (Phase 2a, R5): names that mean the same tool or skill.
// Shared by the checker (Worker) and the browser.
//
// Each entry lists one canonical name first, then its aliases. A trailing "!"
// marks a name that is only recognised with exactly that capitalisation,
// because in lower case it is an ordinary word ("Go", "Word", "Slack", "R").
// Aliases only make two names equal. They never let one skill imply another:
// Excel does not imply Python, React does not imply JavaScript.

export const ALIASES = [
  // Office and productivity
  ["Microsoft Excel", "Excel", "MS Excel"],
  ["Microsoft Word", "MS Word", "Word!"],
  ["Microsoft PowerPoint", "PowerPoint", "MS PowerPoint", "Powerpoint", "PPT!"],
  ["Microsoft Outlook", "MS Outlook", "Outlook!"],
  ["Microsoft Access", "MS Access", "Access!"],
  ["Microsoft Teams", "MS Teams"],
  ["Microsoft Office", "MS Office", "Office 365", "Microsoft 365", "M365"],
  ["Microsoft Project", "MS Project"],
  ["Microsoft Visio", "Visio", "MS Visio"],
  ["SharePoint", "Sharepoint", "MS SharePoint"],
  ["Google Sheets", "Sheets!"],
  ["Google Docs"],
  ["Google Slides"],
  ["Google Workspace", "G Suite", "GSuite"],
  ["Notion!"],
  ["Slack!"],
  ["Trello"],
  ["Asana"],
  ["Jira", "JIRA"],
  ["Confluence"],
  ["Airtable"],
  ["Zapier"],
  ["Canva"],
  ["Miro!"],
  // Data and analytics
  ["SQL", "Structured Query Language"],
  ["MySQL"],
  ["PostgreSQL", "Postgres"],
  ["Microsoft SQL Server", "SQL Server", "MSSQL", "MS SQL"],
  ["Oracle Database", "Oracle DB"],
  ["SQLite"],
  ["MongoDB", "Mongo!"],
  ["Redis"],
  ["Snowflake!"],
  ["BigQuery", "Google BigQuery"],
  ["Amazon Redshift", "Redshift"],
  ["Databricks"],
  ["Apache Spark", "Spark!", "PySpark"],
  ["Apache Kafka", "Kafka"],
  ["Apache Airflow", "Airflow"],
  ["dbt!", "data build tool"],
  ["Tableau"],
  ["Microsoft Power BI", "Power BI", "PowerBI", "PBI!"],
  ["Looker", "Looker Studio", "Google Data Studio", "Data Studio"],
  ["Qlik", "QlikView", "Qlik Sense"],
  ["Alteryx"],
  ["SAS!"],
  ["SPSS", "IBM SPSS"],
  ["Stata!"],
  ["MATLAB", "Matlab"],
  ["pandas!", "Pandas!"],
  ["NumPy", "Numpy"],
  ["scikit-learn", "sklearn", "Scikit-learn"],
  ["TensorFlow", "Tensorflow"],
  ["PyTorch", "Pytorch"],
  ["Jupyter", "Jupyter Notebook", "JupyterLab"],
  ["Machine Learning", "ML!"],
  ["Artificial Intelligence", "AI!"],
  ["Natural Language Processing", "NLP"],
  ["Large Language Models", "LLM", "LLMs"],
  ["Data Analysis", "data analytics"],
  ["Data Visualisation", "Data Visualization", "data viz"],
  ["Extract, Transform, Load", "ETL"],
  ["A/B Testing", "A/B tests", "AB testing", "split testing"],
  ["Statistics", "statistical analysis"],
  // Programming
  ["Python", "Python 3"],
  ["R!", "R programming", "RStudio"],
  ["JavaScript", "JS!", "Javascript", "ECMAScript", "ES6"],
  ["TypeScript", "TS!", "Typescript"],
  ["Java"],
  ["Kotlin"],
  ["Swift!"],
  ["Objective-C"],
  ["C!", "C language"],
  ["C++", "CPP!"],
  ["C#", "C Sharp", "CSharp"],
  [".NET", "dotnet", "ASP.NET", ".NET Core"],
  ["Go!", "Golang"],
  ["Rust!"],
  ["Ruby!", "Ruby on Rails", "Rails!"],
  ["PHP"],
  ["Laravel"],
  ["Scala!"],
  ["Dart!"],
  ["Flutter"],
  ["React", "React.js", "ReactJS"],
  ["React Native"],
  ["Angular", "AngularJS"],
  ["Vue", "Vue.js", "VueJS"],
  ["Next.js", "NextJS"],
  ["Node.js", "NodeJS", "Node!"],
  ["Express", "Express.js"],
  ["Django"],
  ["Flask!"],
  ["FastAPI"],
  ["Spring Boot", "Spring!"],
  ["HTML", "HTML5"],
  ["CSS", "CSS3"],
  ["Tailwind CSS", "Tailwind"],
  ["GraphQL"],
  ["REST APIs", "REST API", "RESTful", "REST!"],
  ["Git", "GitHub", "GitLab", "Bitbucket"],
  ["Bash", "Shell scripting"],
  ["Linux"],
  ["VBA", "Excel VBA", "Visual Basic"],
  ["Google Apps Script", "Apps Script"],
  // Cloud and DevOps
  ["Amazon Web Services", "AWS"],
  ["Google Cloud", "Google Cloud Platform", "GCP"],
  ["Microsoft Azure", "Azure"],
  ["Cloudflare"],
  ["Docker"],
  ["Kubernetes", "K8s"],
  ["Terraform"],
  ["CI/CD", "continuous integration", "continuous delivery"],
  ["Jenkins"],
  ["GitHub Actions"],
  // Marketing and sales
  ["Google Analytics", "GA!", "GA4", "Universal Analytics"],
  ["Google Ads", "AdWords", "Google AdWords"],
  ["Google Tag Manager", "GTM!"],
  ["Search Engine Optimisation", "Search Engine Optimization", "SEO"],
  ["Search Engine Marketing", "SEM"],
  ["Pay-Per-Click", "PPC"],
  ["Meta Ads", "Facebook Ads", "Instagram Ads"],
  ["Customer Relationship Management", "CRM"],
  ["Salesforce", "SFDC"],
  ["HubSpot", "Hubspot"],
  ["Mailchimp", "MailChimp"],
  ["Shopify"],
  ["WordPress", "Wordpress"],
  ["Hootsuite"],
  ["Semrush", "SEMrush"],
  ["Ahrefs"],
  ["Key Performance Indicators", "KPI", "KPIs"],
  ["Return on Investment", "ROI"],
  ["Objectives and Key Results", "OKR", "OKRs"],
  // Design
  ["Figma"],
  ["Sketch!"],
  ["Adobe Photoshop", "Photoshop"],
  ["Adobe Illustrator", "Illustrator!"],
  ["Adobe InDesign", "InDesign"],
  ["Adobe XD", "XD!"],
  ["Adobe Premiere Pro", "Premiere Pro", "Premiere!"],
  ["Adobe After Effects", "After Effects"],
  ["Adobe Creative Suite", "Adobe Creative Cloud", "Creative Cloud"],
  ["User Experience", "UX"],
  ["User Interface", "UI!"],
  ["AutoCAD", "Autocad"],
  ["SolidWorks", "Solidworks"],
  ["Revit"],
  // Finance, business and operations
  ["SAP!", "SAP ERP", "SAP S/4HANA"],
  ["Oracle!", "Oracle ERP", "Oracle NetSuite", "NetSuite"],
  ["Microsoft Dynamics", "Dynamics 365", "MS Dynamics"],
  ["Enterprise Resource Planning", "ERP"],
  ["Xero"],
  ["QuickBooks", "Quickbooks"],
  ["Bloomberg Terminal", "Bloomberg!"],
  ["Financial Modelling", "Financial Modeling"],
  ["Discounted Cash Flow", "DCF"],
  ["Generally Accepted Accounting Principles", "GAAP"],
  ["International Financial Reporting Standards", "IFRS", "SFRS"],
  ["Anti-Money Laundering", "AML"],
  ["Know Your Customer", "KYC"],
  ["Goods and Services Tax", "GST"],
  ["Personal Data Protection Act", "PDPA"],
  ["General Data Protection Regulation", "GDPR"],
  ["Agile!", "Agile methodology"],
  ["Scrum!", "Scrum Master"],
  ["Kanban"],
  ["Lean Six Sigma", "Six Sigma"],
  ["Lean!"],
  ["Project Management Professional", "PMP"],
  ["Certified Public Accountant", "CPA"],
  ["ACCA"],
  ["Chartered Financial Analyst", "CFA"],
  ["Chartered Accountant", "CA Singapore"],
  ["ISO 9001"],
  ["Workplace Safety and Health", "WSH"],
  ["Standard Operating Procedures", "SOP", "SOPs"],
  // Languages (spoken)
  ["Mandarin", "Mandarin Chinese", "Chinese (Mandarin)"],
  ["Malay", "Bahasa Melayu"],
  ["Tamil"],
  ["Bahasa Indonesia"],
  ["Cantonese"],
  ["Hokkien"],
  ["Japanese"],
  ["Korean"],
  ["Hindi"],
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Lower-case key used to compare names ("Node.js " → "node.js"). */
export const keyOf = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * A regex that finds `name` as a whole word or phrase. Case-insensitive
 * unless `exact`. Letters, digits and "+#" next to it break the match, so
 * "Go" doesn't match "Google" and "C" doesn't match "C++".
 */
export function phraseRe(name, exact = false) {
  const n = String(name).trim();
  const body = escapeRe(n).replace(/\s+/g, "\\s+");
  // One-letter names ("C", "R") also must not touch "-&/'": "C-suite", "R&D", "A/B".
  const edge = n.length === 1 ? "A-Za-z0-9+#&/'-" : "A-Za-z0-9+#";
  return new RegExp(`(?<![${edge}])${body}(?![${edge}]|\\.[A-Za-z0-9])`, exact ? "g" : "gi");
}

/**
 * Build the alias index. `extra` is admin-added entries in the same format
 * (added to the built-in list, never replacing it).
 * Returns { names: [{name, canon, exact, re}], byKey: Map(key → canon), groups: Map(canon → names[]) }
 */
export function makeAliasIndex(extra = []) {
  const names = [];
  const byKey = new Map();
  const groups = new Map();
  for (const entry of [...ALIASES, ...(Array.isArray(extra) ? extra : [])]) {
    if (!Array.isArray(entry) || entry.length === 0) continue;
    const canon = String(entry[0]).replace(/!$/, "").trim();
    if (!canon) continue;
    const ckey = keyOf(canon);
    // An admin entry naming an existing canonical/alias joins that group.
    const target = byKey.get(ckey) || canon;
    const list = groups.get(target) || [];
    for (const raw of entry) {
      const exact = String(raw).endsWith("!");
      const name = String(raw).replace(/!$/, "").trim();
      if (!name) continue;
      if (!exact && !byKey.has(keyOf(name))) byKey.set(keyOf(name), target);
      if (exact) byKey.set("!" + name, target);
      const item = { name, canon: target, exact, re: phraseRe(name, exact) };
      names.push(item);
      list.push(item);
    }
    groups.set(target, list);
  }
  // Longest first, so "Google Analytics" wins over "Google" and "React Native" over "React".
  names.sort((a, b) => b.name.length - a.name.length);
  return { names, byKey, groups };
}

/** Canonical name for `term`, or null when it isn't a known skill. */
export function canon(term, index) {
  const t = String(term || "").trim();
  return index.byKey.get("!" + t) || index.byKey.get(keyOf(t)) || null;
}

/** Does `text` mention the skill group `canonName` under any of its names? */
export function mentionsSkill(text, canonName, index) {
  const list = index.groups.get(canonName) || [];
  return list.some((n) => { n.re.lastIndex = 0; return n.re.test(String(text || "")); });
}
