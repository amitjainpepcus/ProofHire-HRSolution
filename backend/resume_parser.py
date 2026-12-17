"""
resume_parser.py - Text & Entity Extraction for ProofHire
Extracts text from PDF (PyMuPDF) and DOCX (python-docx) files,
and identifies basic candidate information: Name, Email, and Phone.

Phase 3: the old enrich_candidate_profile() (fake scores, hard-coded education,
location, experience) was removed. Evaluation now lives in ai_agent.py.
"""

import os
import re
from typing import Any, Dict, List, Optional
import pymupdf as fitz
from docx import Document


def extract_text_from_pdf(file_path: str) -> str:
    """
    Extracts plain text from all pages of a PDF file using PyMuPDF (fitz).
    Reads bytes in-memory so failed opens never lock the uploaded temp file on Windows.
    """
    text_chunks = []
    try:
        with open(file_path, "rb") as fh:
            pdf_bytes = fh.read()
        with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
            for page_num in range(len(doc)):
                page = doc[page_num]
                page_text = page.get_text("text")
                if page_text and page_text.strip():
                    text_chunks.append(page_text.strip())
        return "\n\n".join(text_chunks)
    except Exception as e:
        raise ValueError(f"Failed to extract text from PDF: {str(e)}")


def extract_text_from_docx(file_path: str) -> str:
    """
    Extracts plain text from paragraphs and tables of a DOCX file using python-docx.
    """
    text_chunks = []
    try:
        doc = Document(file_path)
        
        # 1. Extract from paragraphs
        for paragraph in doc.paragraphs:
            text = paragraph.text.strip()
            if text:
                text_chunks.append(text)

        # 2. Extract from tables (many resumes format contact/skills inside tables)
        for table in doc.tables:
            for row in table.rows:
                row_texts = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if row_texts:
                    text_chunks.append(" | ".join(row_texts))

        return "\n".join(text_chunks)
    except Exception as e:
        raise ValueError(f"Failed to extract text from DOCX: {str(e)}")


def extract_email(text: str) -> Optional[str]:
    """
    Extracts the first valid email address found in the resume text using regex.
    """
    email_pattern = r'[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+'
    match = re.search(email_pattern, text)
    if match:
        return match.group(0).strip().lower()
    return None


def extract_phone(text: str) -> Optional[str]:
    """
    Extracts the first phone number in the resume text.
    Handles US formats (+1 (555) 123-4567, 555.123.4567) and international ones
    (+91 98450 12345, +44 7700 900123, +65 9123 4567). Year ranges like 2019 - 2023 are ignored.
    """
    us_pattern = r'(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}'
    intl_pattern = r'\+\d{1,3}[\s.-]?(?:\(?\d{1,5}\)?[\s.-]?){2,5}\d{2,5}'
    for pattern in (intl_pattern, us_pattern):
        for match in re.finditer(pattern, text):
            candidate = match.group(0).strip()
            digits = re.sub(r'\D', '', candidate)
            if 8 <= len(digits) <= 15 and not re.fullmatch(r'(19|20)\d{2}\s*-\s*(19|20)\d{2}', candidate):
                return candidate
    return None


def extract_candidate_name(text: str, filename: str) -> str:
    """
    Identifies the candidate name using resume header heuristics,
    falling back to a cleaned version of the uploaded filename.
    """
    # 1. Try parsing from the first few non-empty lines of text
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    ignore_keywords = [
        "resume", "curriculum vitae", "cv", "page", "email", "phone",
        "contact", "summary", "objective", "profile", "experience", "skills",
        "http", "www", "linkedin", "github"
    ]

    for line in lines[:6]:
        lower_line = line.lower()
        # Skip lines that contain headers, emails, numbers, or URLs
        if any(keyword in lower_line for keyword in ignore_keywords):
            continue
        if "@" in line or any(char.isdigit() for char in line):
            continue

        words = line.split()
        # Candidate names are typically 2 to 4 capitalized words (e.g. "Alex Rivera", "Dr. Jane Doe")
        if 2 <= len(words) <= 4:
            if all(w[0].isupper() or w in ["de", "van", "von", "Jr.", "Sr.", "III"] for w in words if w):
                return line.strip()

    # 2. Fallback: Parse name from filename
    # Example: "Alex_Rivera_Senior_FullStack_Resume.pdf" -> "Alex Rivera"
    base_name = os.path.splitext(filename)[0]
    cleaned = re.sub(r'[-_]', ' ', base_name)
    tokens = cleaned.split()

    filtered_tokens = []
    stop_words = {
        "resume", "cv", "updated", "final", "developer", "engineer",
        "senior", "junior", "lead", "fullstack", "frontend", "backend",
        "architect", "latest", "doc", "pdf", "profile"
    }
    
    for token in tokens:
        if token.lower() in stop_words:
            break  # Stop when role or document descriptor begins
        filtered_tokens.append(token)

    if filtered_tokens:
        candidate_name = " ".join(filtered_tokens).title()
        if len(candidate_name) >= 3:
            return candidate_name

    return base_name.replace('_', ' ').replace('-', ' ').title()


def parse_resume(file_path: str, original_filename: str) -> Dict[str, Any]:
    """
    Primary parsing entry point:
    1. Determines file type (.pdf or .docx).
    2. Extracts full plain text.
    3. Extracts candidate name, email, and phone number.
    Returns a structured dictionary of extracted information.
    """
    ext = os.path.splitext(original_filename)[1].lower()

    if ext == ".pdf":
        text = extract_text_from_pdf(file_path)
    elif ext == ".docx":
        text = extract_text_from_docx(file_path)
    else:
        raise ValueError(f"Unsupported file format: {ext}. Only PDF (.pdf) and Word (.docx) are supported.")

    if not text.strip():
        text = f"[No readable text content extracted from {original_filename}]"

    email = extract_email(text)
    phone = extract_phone(text)
    name = extract_candidate_name(text, original_filename)

    return {
        "name": name,
        "email": email,
        "phone": phone,
        "resume_text": text,
        "filename": original_filename
    }


COMMON_SKILLS = [
    "Python", "FastAPI", "Django", "Flask", "React", "Next.js", "Vue", "Angular", "JavaScript",
    "TypeScript", "Node.js", "Express", "SQL", "PostgreSQL", "MySQL", "MongoDB", "Redis", "Docker",
    "Kubernetes", "Terraform", "AWS", "GCP", "Azure", "Git", "GitHub Actions", "CI/CD", "Linux", "Bash",
    "HTML", "CSS", "Tailwind", "REST API", "GraphQL", "Snowflake", "Power BI", "Tableau", "Java",
    "Spring", "Go", "Golang", "C++", "C#", ".NET", "Microservices", "Data Modeling", "Spark", "Kafka",
    "Airflow", "Pandas", "NumPy", "scikit-learn", "TensorFlow", "PyTorch", "Machine Learning", "LLM",
    "Jest", "Redux", "Figma",
]


def _skill_pattern(skill: str) -> re.Pattern:
    # Very short names ("Go") are matched case-sensitively so the verb "go" isn't counted.
    flags = 0 if len(skill) <= 2 else re.IGNORECASE
    return re.compile(r"(?<![\w])" + re.escape(skill) + r"(?![\w])", flags)


def extract_skills_from_text(text: str) -> List[str]:
    """Known technical skills mentioned in the resume (empty list if none - no made-up defaults)."""
    return [skill for skill in COMMON_SKILLS if _skill_pattern(skill).search(text)]


def extract_experience_years(text: str) -> Optional[float]:
    """Largest 'N years' / 'N+ years' figure stated in the resume, if any (ignores > 45)."""
    values = [float(m) for m in re.findall(r"(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years|yrs)", text, re.IGNORECASE)]
    values = [v for v in values if 0 < v <= 45]
    return max(values) if values else None


def extract_role_from_text(text: str, filename: str) -> str:
    """Infers the candidate's headline role from the resume header or filename."""
    lines = [l.strip() for l in text.split("\n") if l.strip()]
    role_keywords = ["engineer", "developer", "architect", "analyst", "manager", "specialist",
                     "designer", "consultant", "scientist", "lead"]
    for line in lines[:8]:
        lower = line.lower()
        if any(rk in lower for rk in role_keywords) and len(line.split()) <= 6 and "@" not in line:
            return line.title()
    cleaned = filename.replace("_", " ").replace("-", " ").lower()
    for role in ["Senior Full Stack Developer", "Frontend Developer", "Backend Developer", "Cloud Architect",
                 "Data Scientist", "Software Engineer", "Full Stack Engineer"]:
        if role.lower() in cleaned:
            return role
    return ""
