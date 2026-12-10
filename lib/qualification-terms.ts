// Canonical names keep aliases from earning multiple credits for the same skill.
const vocabulary = [
  "Webpack", "Babel", "Sass|SCSS", "React|React.js|ReactJS", "JavaScript|JS", "TypeScript|TS",
  "Node.js|NodeJS", "Vue|Vue.js", "Angular", "Next.js|NextJS", "HTML|HTML5", "CSS|CSS3", "Tailwind CSS|Tailwind",
  "Python", "Java", "Kotlin", "Swift", "Rust", "Golang|Go language", "C++", "C#", ".NET", "SQL",
  "PostgreSQL|Postgres", "MySQL", "Redis", "MongoDB", "SQLite", "GraphQL", "REST|RESTful", "gRPC",
  "Docker", "Kubernetes|K8s", "Terraform", "Linux", "Git", "GitHub Actions", "Jenkins", "CI/CD",
  "AWS|Amazon Web Services", "Azure", "Google Cloud|GCP", "S3", "EC2", "Lambda", "ArgoCD|Argo CD",
  "Pandas", "NumPy", "PyTorch", "TensorFlow", "scikit-learn", "MATLAB", "Spark", "Kafka", "Airflow",
  "Django", "Flask", "FastAPI", "Spring Boot", "Express.js|ExpressJS", "Jest", "Playwright", "Cypress",
  "Power BI", "Tableau", "Excel", "AutoCAD", "SolidWorks", "Figma", "Verilog", "VHDL", "FPGA",
  "Computer Science", "Electrical Engineering", "Computer Engineering", "Mechanical Engineering",
  "Machine Learning", "Data Structures", "Algorithms", "Embedded Systems", "Accessibility|Accessible design",
  "AWS Certified Cloud Practitioner", "CompTIA Security+|Security+", "CCNA", "PMP", "CISSP",
];
const patterns = vocabulary.map(value => {
  const aliases = value.split("|");
  const escaped = aliases.map(alias => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return { label: aliases[0], pattern: new RegExp(`(?<![a-z0-9+#.])(?:${escaped.join("|")})(?![a-z0-9+#]|\\.[a-z])`, "i") };
});
// These languages have common English homographs. Preserve capitalization.
patterns.push({ label: "Go", pattern: /\bGo(?=\s*(?:[,/)]|programming|developer|language|and (?:Python|Rust|Java)))/ },
  { label: "C", pattern: /\bC(?![+#\w])/ }, { label: "R", pattern: /\bR\b/ });

export function qualificationTerms(text: string) {
  return patterns.filter(({ pattern }) => pattern.test(text)).map(({ label }) => label);
}
