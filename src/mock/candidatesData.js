// Mock Data for ProofHire – AI Resume-to-Job Fit Explainer
// Phase 3: the app now uses real AI evaluations from the backend. Only DEFAULT_JOB and
// getFitBandBadge are used at runtime; INITIAL_CANDIDATES is kept as a reference example.

export const DEFAULT_JOB = {
  title: "Senior Full Stack Engineer (React / Node.js)",
  company: "CloudScale Technologies",
  location: "San Francisco, CA (Hybrid)",
  experienceRequired: "5+ Years",
  description: `We are looking for a Senior Full Stack Engineer to lead the design and development of our customer-facing web platforms and scalable microservices.

Key Responsibilities & Requirements:
• 5+ years of solid experience in modern React (Hooks, state management, performance optimization) and modern JavaScript (ES6+).
• Strong hands-on backend expertise in Node.js, Express, and REST/GraphQL API design.
• Practical knowledge of relational databases (PostgreSQL) and database indexing/query tuning.
• Experience building containerized services with Docker and deploying to Cloud platforms (AWS / GCP) with automated CI/CD pipelines.
• Proven track record of collaborating in agile environments, driving code reviews, and mentoring junior engineers.
• Strong problem-solving skills with a focus on product reliability and clean software architecture.`
};

export const INITIAL_CANDIDATES = [
  {
    id: "cand-1",
    name: "Alex Rivera",
    email: "alex.rivera@example.com",
    role: "Senior Full Stack Developer",
    location: "Austin, TX",
    experience: "6 years",
    experienceYears: 6,
    fitScore: 94,
    fitBand: "Strong Fit",
    topStrength: "Deep React architecture & enterprise Node.js microservices with PostgreSQL",
    mainGap: "Limited hands-on Kubernetes orchestration; primarily uses AWS ECS/Docker",
    summary: "Senior Full Stack Engineer with 6+ years building high-throughput SaaS platforms. Spearheaded migration of legacy monolith to React 18 and Node microservices, scaling platform to 2.5M MAU while reducing API latency by 38%.",
    skills: ["React", "JavaScript", "TypeScript", "Node.js", "Express", "PostgreSQL", "Docker", "AWS", "GraphQL", "Tailwind CSS", "Jest", "CI/CD"],
    education: {
      degree: "B.S. in Computer Science",
      institution: "University of Texas at Austin",
      year: "2018"
    },
    workHistory: [
      {
        role: "Senior Software Engineer",
        company: "Vanguard Tech Labs",
        period: "2021 - Present (3 yrs)",
        bullets: [
          "Architected responsive enterprise dashboard in React 18, improving page load speed by 42%.",
          "Built and maintained 8 Node.js/Express microservices interfacing with PostgreSQL and Redis.",
          "Designed automated CI/CD pipelines deploying containerized Docker services to AWS ECS."
        ]
      },
      {
        role: "Full Stack Engineer",
        company: "Nexus Interactive",
        period: "2018 - 2021 (3 yrs)",
        bullets: [
          "Developed customer portal features utilizing React, Redux, and RESTful APIs.",
          "Refactored relational database queries in PostgreSQL, lowering CPU spike duration by 25%."
        ]
      }
    ],
    projects: [
      {
        name: "Enterprise Data Hub",
        tech: "React, Node.js, PostgreSQL, Docker",
        description: "Self-service analytics platform for 15,000+ daily business users with real-time WebSocket sync."
      },
      {
        name: "CloudOps Provisioner",
        tech: "Node.js, AWS SDK, Terraform",
        description: "CLI and Web UI tool enabling engineering squads to provision isolated staging environments."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "full",
        statusLabel: "Full Match",
        confidence: 96,
        evidence: "6 years professional React experience. Spearheaded enterprise dashboard migration to React 18 with 42% speed improvement at Vanguard Tech Labs."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "full",
        statusLabel: "Full Match",
        confidence: 95,
        evidence: "Maintains 8 production Node/Express microservices with PostgreSQL and Redis. Documented GraphQL schema serving 2.5M MAU."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "full",
        statusLabel: "Full Match",
        confidence: 92,
        evidence: "Refactored PostgreSQL queries and schemas, directly optimizing database query execution by 25%."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "full",
        statusLabel: "Full Match",
        confidence: 91,
        evidence: "Built automated GitHub Actions CI/CD pipelines deploying Dockerized containers into AWS ECS."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 88,
        evidence: "Led sprint demos, conducted weekly architecture reviews, and mentored 4 junior engineers."
      }
    ],
    strengths: [
      "Exceptional synergy between frontend React component design and backend Node throughput.",
      "Demonstrated measurable business impact (42% page load boost, 38% latency reduction).",
      "Robust testing culture with Jest and integration test coverage.",
      "Active production experience in AWS cloud deployments and container workflows."
    ],
    gaps: [
      "Resume shows minimal Kubernetes / Helm charts experience (relies predominantly on AWS ECS).",
      "No direct mention of Python/AI model API integration if the team shifts into machine learning pipelines."
    ],
    suggestedQuestions: [
      "Can you walk through how you diagnosed and resolved the 38% API latency bottleneck in your Node/Express microservices?",
      "How did you structure state management and caching across React 18 and GraphQL in your enterprise dashboard?",
      "What strategies do you use for zero-downtime database migrations with PostgreSQL in active production?"
    ]
  },
  {
    id: "cand-2",
    name: "Priya Sharma",
    email: "priya.sharma@example.com",
    role: "Lead Frontend & Full Stack Architect",
    location: "San Jose, CA",
    experience: "7 years",
    experienceYears: 7,
    fitScore: 89,
    fitBand: "Strong Fit",
    topStrength: "Frontend system architecture, design systems & GraphQL integration",
    mainGap: "Stronger on serverless & frontend than deep relational database administration",
    summary: "Senior Architect with 7 years of engineering experience crafting responsive, accessible web applications. Proven leader in component design systems, state orchestration, and GraphQL middleware with high test coverage.",
    skills: ["React", "TypeScript", "JavaScript", "GraphQL", "Node.js", "Next.js", "Tailwind CSS", "AWS Lambda", "PostgreSQL", "Jest", "Cypress"],
    education: {
      degree: "M.S. in Software Engineering",
      institution: "San Jose State University",
      year: "2017"
    },
    workHistory: [
      {
        role: "Lead Frontend Engineer",
        company: "Starlight SaaS",
        period: "2020 - Present (4 yrs)",
        bullets: [
          "Built company-wide component library in React/Tailwind adopted across 6 cross-functional engineering teams.",
          "Implemented federated GraphQL layer in Node.js aggregating 4 legacy REST endpoints.",
          "Coached 6 developers through weekly architecture roundtables and pair programming."
        ]
      },
      {
        role: "Software Engineer",
        company: "OmniFin Systems",
        period: "2017 - 2020 (3 yrs)",
        bullets: [
          "Created interactive investment analytics dashboards using React and D3.js.",
          "Engineered backend microservices in Node.js deployed on AWS Lambda."
        ]
      }
    ],
    projects: [
      {
        name: "Universal Component Library",
        tech: "React, Tailwind, Storybook",
        description: "Accessible design system with 45+ headless components and WCAG AAA compliance."
      },
      {
        name: "Financial Data Visualizer",
        tech: "React, GraphQL, Node.js",
        description: "Interactive real-time charting platform handling 50k concurrent tickers."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "full",
        statusLabel: "Full Match",
        confidence: 98,
        evidence: "7 years verifiable experience. Built universal React design system used by 6 internal teams."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "full",
        statusLabel: "Full Match",
        confidence: 90,
        evidence: "Implemented federated GraphQL Gateway in Node.js consolidating multiple legacy REST APIs."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 72,
        evidence: "Interacted with PostgreSQL via Prisma ORM; core focus has been serverless APIs rather than deep DBA query tuning."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "full",
        statusLabel: "Full Match",
        confidence: 85,
        evidence: "Extensive AWS Lambda and cloud deployment background with GitLab CI/CD pipelines."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 95,
        evidence: "Served as Lead Frontend Engineer; conducted code reviews and steered technical roadmap for 6 teams."
      }
    ],
    strengths: [
      "Outstanding UI/UX sense, design system governance, and accessibility standards.",
      "Advanced mastery of React hooks, rendering lifecycles, and state optimization.",
      "Strong mentorship pedigree and cross-functional team coordination."
    ],
    gaps: [
      "Less hands-on experience in complex Postgres database indexing, replica configurations, and raw SQL queries.",
      "Prefers serverless server patterns over standalone stateful Docker containers."
    ],
    suggestedQuestions: [
      "How do you approach federated GraphQL caching and error handling across independent microservices?",
      "Describe a scenario where you had to push back on design or product specifications to preserve frontend performance.",
      "How would you handle heavy analytical queries in PostgreSQL if serverless functions hit connection limits?"
    ]
  },
  {
    id: "cand-3",
    name: "Marcus Vance",
    email: "marcus.vance@example.com",
    role: "Backend-Heavy Full Stack Engineer",
    location: "Denver, CO",
    experience: "5 years",
    experienceYears: 5,
    fitScore: 81,
    fitBand: "Good Fit",
    topStrength: "High-scale PostgreSQL tuning, Node.js microservices & Docker DevOps",
    mainGap: "React experience is functional; limited experience with modern design systems and advanced CSS",
    summary: "Full Stack Engineer with strong backend inclination and 5 years experience. Specialized in building fault-tolerant Node and Python APIs, optimizing PostgreSQL query plans, and managing Docker containers in cloud infrastructure.",
    skills: ["Node.js", "PostgreSQL", "React", "Docker", "AWS", "Python", "Redis", "Kafka", "REST APIs", "Git"],
    education: {
      degree: "B.S. in Computer Engineering",
      institution: "Colorado School of Mines",
      year: "2019"
    },
    workHistory: [
      {
        role: "Software Engineer",
        company: "Apex Cloud Services",
        period: "2021 - Present (3 yrs)",
        bullets: [
          "Engineered distributed event streaming pipelines processing 10M records/day with Kafka and Node.",
          "Optimized PostgreSQL queries via partitioning and custom composite indexes, cutting response times by 50%.",
          "Built internal admin dashboards using React and Bootstrap."
        ]
      },
      {
        role: "Junior Full Stack Developer",
        company: "BaseCamp Logistics",
        period: "2019 - 2021 (2 yrs)",
        bullets: [
          "Developed Node.js REST APIs and integrated warehouse tracking hardware.",
          "Contributed to frontend web portals built in React."
        ]
      }
    ],
    projects: [
      {
        name: "Telemetry Streaming Engine",
        tech: "Node.js, Kafka, PostgreSQL, Docker",
        description: "IoT telemetry ingestion pipeline processing over 100k events/sec."
      },
      {
        name: "Ops Fleet Dashboard",
        tech: "React, Express, Redis",
        description: "Real-time fleet tracking dashboard for warehouse dispatchers."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 70,
        evidence: "5 years total JavaScript experience, but React usage was primarily internal admin portals rather than public consumer apps."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "full",
        statusLabel: "Full Match",
        confidence: 96,
        evidence: "Architected high-throughput Node.js microservices handling 10M daily events with REST and Kafka."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "full",
        statusLabel: "Full Match",
        confidence: 98,
        evidence: "Top tier Postgres expertise: partitioning, composite indexes, query plan analysis, cutting latency by 50%."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "full",
        statusLabel: "Full Match",
        confidence: 92,
        evidence: "Maintains Docker compose files and AWS ECS deployment clusters with automated testing."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 82,
        evidence: "Regular participant in daily standups and backend PR reviews across engineering teams."
      }
    ],
    strengths: [
      "Superb database tuning, index design, and high-concurrency systems understanding.",
      "Rock-solid Docker and AWS deployment fluency.",
      "Dual proficiency in Node.js and Python for versatile microservices."
    ],
    gaps: [
      "Frontend work is limited to utilitarian admin panels; lacks modern Tailwind or CSS animation expertise.",
      "Has not managed complex client-side state libraries like Redux Toolkit or Zustand."
    ],
    suggestedQuestions: [
      "Can you describe how you diagnose slow Postgres queries using EXPLAIN ANALYZE and table statistics?",
      "How do you handle error boundaries and optimistic UI updates on the React side when calling asynchronous backend jobs?",
      "What trade-offs did you encounter when choosing Kafka vs standard Redis queues for event streaming?"
    ]
  },
  {
    id: "cand-4",
    name: "Amina Diallo",
    email: "amina.diallo@example.com",
    role: "Full Stack Product Engineer",
    location: "Atlanta, GA",
    experience: "5 years",
    experienceYears: 5,
    fitScore: 86,
    fitBand: "Good Fit",
    topStrength: "Balanced full-stack delivery speed, clean React interfaces, and solid Node APIs",
    mainGap: "Moderate experience with enterprise GraphQL federation; primarily REST-based",
    summary: "Full Stack Engineer with 5 years experience taking software products from conception to launch. Proven record of rapid feature delivery, writing maintainable React/Node codebases, and collaborating closely with product designers.",
    skills: ["React", "JavaScript", "Node.js", "Express", "PostgreSQL", "MongoDB", "Docker", "GCP", "REST APIs", "Tailwind CSS"],
    education: {
      degree: "B.S. in Information Technology",
      institution: "Georgia Institute of Technology",
      year: "2019"
    },
    workHistory: [
      {
        role: "Full Stack Engineer",
        company: "Horizon Health Tech",
        period: "2021 - Present (3 yrs)",
        bullets: [
          "Built patient scheduling React application with HIPAA-compliant Node.js REST API.",
          "Migrated relational patient records to PostgreSQL with automated backups on GCP.",
          "Introduced Tailwind CSS, decreasing UI development turnaround by 30%."
        ]
      },
      {
        role: "Web Application Developer",
        company: "PixelCraft Media",
        period: "2019 - 2021 (2 yrs)",
        bullets: [
          "Developed customer dashboards and CMS tools using React and Express.",
          "Maintained Dockerized development environments for 12 local engineers."
        ]
      }
    ],
    projects: [
      {
        name: "CareSync Telehealth",
        tech: "React, WebRTC, Node.js, PostgreSQL",
        description: "Telehealth video consultation portal with synchronized medical notes."
      },
      {
        name: "QuickDoc Portal",
        tech: "React, Tailwind, Express",
        description: "Patient check-in kiosk web app operating on tablet devices."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "full",
        statusLabel: "Full Match",
        confidence: 88,
        evidence: "5 years building production React applications with Hooks, context, and responsive Tailwind styling."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "full",
        statusLabel: "Full Match",
        confidence: 85,
        evidence: "Created and maintained secure Express REST APIs for medical records and user authentication."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "full",
        statusLabel: "Full Match",
        confidence: 84,
        evidence: "Designed HIPAA-compliant PostgreSQL schemas with automated daily snapshots on GCP Cloud SQL."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "full",
        statusLabel: "Full Match",
        confidence: 83,
        evidence: "Containerized full stack apps with Docker; deployed to Google Cloud Run and App Engine."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 86,
        evidence: "Active participant in sprint planning, retrospective facilitation, and peer code reviews."
      }
    ],
    strengths: [
      "Balanced proficiency across both frontend design implementation and backend API integrity.",
      "Strong background in secure data handling and regulated compliance requirements.",
      "Agile product mindset with an emphasis on quick iteration and clean ergonomics."
    ],
    gaps: [
      "Experience with AWS is secondary to Google Cloud Platform (GCP).",
      "Less familiarity with GraphQL query federations and distributed microservice message queues."
    ],
    suggestedQuestions: [
      "How did you address HIPAA compliance and sensitive credential management in your Node and React apps?",
      "Can you contrast deploying services on Google Cloud Run versus AWS ECS?",
      "Walk us through how you organize reusable hooks and data fetching layers in React without unnecessary re-renders."
    ]
  },
  {
    id: "cand-5",
    name: "Elena Rostova",
    email: "elena.rostova@example.com",
    role: "Frontend-Focused Web Developer",
    location: "Chicago, IL",
    experience: "4 years",
    experienceYears: 4,
    fitScore: 73,
    fitBand: "Moderate Fit",
    topStrength: "Pixel-perfect React component design, accessibility (WCAG), and modern CSS",
    mainGap: "Only 4 years total experience (below 5+ req); limited backend microservices and database tuning",
    summary: "Dedicated Frontend Developer with 4 years experience creating accessible, intuitive user interfaces. Deep fluency in modern React, Tailwind CSS, and frontend state management. Basic Node API development.",
    skills: ["React", "JavaScript", "HTML5", "CSS3", "Tailwind CSS", "Redux", "REST APIs", "Node.js (Basic)", "Jest", "Figma"],
    education: {
      degree: "B.A. in Digital Media & Web Design",
      institution: "DePaul University",
      year: "2020"
    },
    workHistory: [
      {
        role: "Frontend Engineer",
        company: "BrightPath E-Commerce",
        period: "2021 - Present (3 yrs)",
        bullets: [
          "Developed checkout and product detail React pages, increasing mobile checkout conversion by 18%.",
          "Collaborated with product designers in Figma to build standardized design system tokens."
        ]
      },
      {
        role: "Junior Web Developer",
        company: "Loop Digital Agency",
        period: "2020 - 2021 (1 yr)",
        bullets: [
          "Built custom responsive marketing websites using React, CSS animations, and headless CMS."
        ]
      }
    ],
    projects: [
      {
        name: "ShopEase Mobile Flow",
        tech: "React, Tailwind, Redux",
        description: "Optimized mobile checkout flow with one-touch payment and micro-interactions."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 76,
        evidence: "Candidate has 4 years experience (target is 5+ years). Strong core React skills, but slightly under seniority threshold."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 60,
        evidence: "Experience is mostly consuming REST APIs rather than architecting complex backend microservices."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "missing",
        statusLabel: "Gap / Missing",
        confidence: 35,
        evidence: "No significant PostgreSQL or SQL database optimization experience noted on resume."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 58,
        evidence: "Familiar with basic Docker for local dev; minimal production AWS cloud infra ownership."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 82,
        evidence: "Works closely with designers and product managers in 2-week agile sprints."
      }
    ],
    strengths: [
      "Exquisite visual design implementation and user experience sensibility.",
      "High proficiency with CSS, responsive layout systems, and cross-browser testing.",
      "Eager learner with strong communication and design collaboration skills."
    ],
    gaps: [
      "Total experience is 4 years, falling just short of the 5+ years requirement for a Senior role.",
      "Has not architected relational databases or scaled backend systems.",
      "Cloud and DevOps experience is limited to deployment scripts rather than infrastructure management."
    ],
    suggestedQuestions: [
      "Given that this role entails significant backend microservices work, how have you handled Node.js API development in previous roles?",
      "How do you profile and eliminate performance bottlenecks in React rendering trees?",
      "What steps would you take to ramp up on PostgreSQL query optimization and indexing?"
    ]
  },
  {
    id: "cand-6",
    name: "David Chen",
    email: "david.chen@example.com",
    role: "Senior Cloud & Enterprise Backend Specialist",
    location: "Seattle, WA",
    experience: "8 years",
    experienceYears: 8,
    fitScore: 62,
    fitBand: "Low Fit",
    topStrength: "Senior-level Kubernetes, AWS infrastructure, and distributed Java/Go systems",
    mainGap: "Minimal modern React frontend experience; primary specialty is Java/Cloud backend",
    summary: "Senior Infrastructure and Backend Engineer with 8 years building enterprise distributed services, Kubernetes clusters, and cloud automation. Has used basic React for internal tooling, but primary expertise is deep backend infrastructure.",
    skills: ["Java", "Spring Boot", "AWS", "Kubernetes", "PostgreSQL", "Docker", "Go", "Terraform", "Basic React", "Node.js (Basic)"],
    education: {
      degree: "B.S. in Computer Science",
      institution: "University of Washington",
      year: "2016"
    },
    workHistory: [
      {
        role: "Senior Cloud Architect",
        company: "Stratosphere Cloud",
        period: "2020 - Present (4 yrs)",
        bullets: [
          "Managed multi-region Kubernetes clusters across AWS and GCP hosting 40+ microservices.",
          "Architected PostgreSQL sharding and failover topologies with 99.99% uptime."
        ]
      },
      {
        role: "Backend Engineer",
        company: "Pacific Data Works",
        period: "2016 - 2020 (4 yrs)",
        bullets: [
          "Developed core transactional microservices using Java and Spring Boot.",
          "Created occasional React frontend pages for internal diagnostic tools."
        ]
      }
    ],
    projects: [
      {
        name: "Multi-Region Kubernetes Ingress",
        tech: "Kubernetes, AWS EKS, Terraform",
        description: "Zero-loss automated multi-region failover mesh for mission-critical microservices."
      }
    ],
    requirementMatches: [
      {
        id: "req-1",
        requirement: "5+ years modern React & JavaScript experience",
        status: "missing",
        statusLabel: "Gap / Missing",
        confidence: 30,
        evidence: "Candidate is a Java/Cloud backend engineer with only superficial exposure to React for internal admin diagnostics."
      },
      {
        id: "req-2",
        requirement: "Hands-on Node.js & Express REST/GraphQL API design",
        status: "partial",
        statusLabel: "Partial Match",
        confidence: 65,
        evidence: "Deep REST API design experience, but built predominantly in Java / Go rather than Node.js."
      },
      {
        id: "req-3",
        requirement: "Relational database expertise (PostgreSQL)",
        status: "full",
        statusLabel: "Full Match",
        confidence: 99,
        evidence: "Architected multi-region PostgreSQL sharding, automated backups, and 99.99% HA topologies."
      },
      {
        id: "req-4",
        requirement: "Docker containerization & Cloud (AWS/GCP) CI/CD",
        status: "full",
        statusLabel: "Full Match",
        confidence: 99,
        evidence: "World-class Kubernetes, Docker, and Terraform AWS infrastructure capabilities."
      },
      {
        id: "req-5",
        requirement: "Agile collaboration & code review leadership",
        status: "full",
        statusLabel: "Full Match",
        confidence: 92,
        evidence: "8 years senior engineering experience leading infrastructure reviews and architectural roadmaps."
      }
    ],
    strengths: [
      "Elite level cloud infrastructure, Docker, Kubernetes, and enterprise architecture.",
      "Comprehensive database administration, sharding, and resilience knowledge.",
      "Senior leadership experience guiding critical system reliability."
    ],
    gaps: [
      "Severely lacks modern React frontend experience (Hooks, state management, modern CSS/Tailwind).",
      "Would require extensive training on modern JavaScript/Node.js frontend application patterns."
    ],
    suggestedQuestions: [
      "Given your deep Java and Kubernetes background, how do you feel about day-to-day feature development in React?",
      "How would you bridge the architectural differences between Java Spring Boot services and Node.js asynchronous event loops?",
      "Can you describe an incident where a database failover occurred in production and how your team remediated it?"
    ]
  }
];

// Helper to calculate fit band styling
export const getFitBandBadge = (band) => {
  switch (band) {
    case "Strong Fit":
      return {
        bg: "bg-emerald-50 text-emerald-700 border-emerald-200",
        pill: "bg-emerald-500",
        scoreBg: "text-emerald-600 bg-emerald-50 border-emerald-200",
        label: "Strong Fit"
      };
    case "Good Fit":
      return {
        bg: "bg-blue-50 text-blue-700 border-blue-200",
        pill: "bg-blue-500",
        scoreBg: "text-blue-600 bg-blue-50 border-blue-200",
        label: "Good Fit"
      };
    case "Moderate Fit":
      return {
        bg: "bg-amber-50 text-amber-700 border-amber-200",
        pill: "bg-amber-500",
        scoreBg: "text-amber-600 bg-amber-50 border-amber-200",
        label: "Moderate Fit"
      };
    case "Not Evaluated":
      return {
        bg: "bg-slate-100 text-slate-600 border-slate-200",
        pill: "bg-slate-400",
        scoreBg: "text-slate-500 bg-slate-50 border-slate-200",
        label: "Not Evaluated"
      };
    case "Low Fit":
    default:
      return {
        bg: "bg-rose-50 text-rose-700 border-rose-200",
        pill: "bg-rose-500",
        scoreBg: "text-rose-600 bg-rose-50 border-rose-200",
        label: "Low Fit"
      };
  }
};
