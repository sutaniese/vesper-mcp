export type DatasetDomain = 
    | "medicine" 
    | "healthcare" 
    | "security" 
    | "finance" 
    | "education" 
    | "science" 
    | "technology" 
    | "social" 
    | "legal" 
    | "business" 
    | "multimedia" 
    | "nlp" 
    | "computer-vision" 
    | "general" 
    | "unknown";

interface DomainKeywords {
    domain: DatasetDomain;
    keywords: string[];
    weight: number; // Higher weight = more specific match
}

const DOMAIN_KEYWORDS: DomainKeywords[] = [
    {
        domain: "medicine",
        keywords: ["medical", "medicine", "clinical", "diagnosis", "patient", "disease", "symptom", "treatment", "drug", "pharmaceutical", "healthcare", "hospital", "doctor", "physician", "medical imaging", "radiology", "pathology", "oncology", "cardiology"],
        weight: 10
    },
    {
        domain: "healthcare",
        keywords: ["health", "healthcare", "wellness", "public health", "epidemiology", "biomedical", "health data", "medical records", "ehr", "electronic health"],
        weight: 8
    },
    {
        domain: "security",
        keywords: ["security", "cybersecurity", "malware", "vulnerability", "threat", "attack", "defense", "encryption", "privacy", "authentication", "authorization", "penetration testing", "intrusion"],
        weight: 10
    },
    {
        domain: "finance",
        keywords: ["finance", "financial", "banking", "trading", "stock", "market", "investment", "credit", "loan", "mortgage", "cryptocurrency", "bitcoin", "blockchain", "accounting"],
        weight: 9
    },
    {
        domain: "education",
        keywords: ["education", "learning", "student", "academic", "curriculum", "pedagogy", "teaching", "school", "university", "course", "tutorial"],
        weight: 8
    },
    {
        domain: "science",
        keywords: ["scientific", "research", "experiment", "laboratory", "physics", "chemistry", "biology", "astronomy", "geology", "environmental"],
        weight: 7
    },
    {
        domain: "technology",
        keywords: ["software", "programming", "code", "algorithm", "system", "application", "development", "engineering", "technical"],
        weight: 5
    },
    {
        domain: "social",
        keywords: ["social", "society", "community", "demographic", "census", "population", "sociology", "anthropology", "culture"],
        weight: 6
    },
    {
        domain: "legal",
        keywords: ["legal", "law", "court", "judicial", "litigation", "contract", "regulation", "compliance", "legislation"],
        weight: 9
    },
    {
        domain: "business",
        keywords: ["business", "corporate", "enterprise", "company", "organization", "management", "marketing", "sales", "customer"],
        weight: 6
    },
    {
        domain: "multimedia",
        keywords: ["image", "video", "audio", "multimedia", "visual", "photography", "music", "sound"],
        weight: 7
    },
    {
        domain: "nlp",
        keywords: ["natural language", "nlp", "text", "language model", "translation", "sentiment", "text classification", "named entity", "ner", "question answering", "qa"],
        weight: 8
    },
    {
        domain: "computer-vision",
        keywords: ["computer vision", "cv", "image classification", "object detection", "segmentation", "visual", "optical", "camera", "facial recognition"],
        weight: 8
    }
];

export function classifyDomain(
    description: string,
    tags: string[],
    name: string,
    task?: string
): DatasetDomain {
    const text = `${description} ${name} ${tags.join(" ")} ${task || ""}`.toLowerCase();
    
    const scores: Map<DatasetDomain, number> = new Map();
    
    // Initialize scores
    DOMAIN_KEYWORDS.forEach(dk => {
        scores.set(dk.domain, 0);
    });
    
    // Score each domain
    DOMAIN_KEYWORDS.forEach(dk => {
        let matches = 0;
        dk.keywords.forEach(keyword => {
            if (text.includes(keyword.toLowerCase())) {
                matches++;
            }
        });
        if (matches > 0) {
            const currentScore = scores.get(dk.domain) || 0;
            scores.set(dk.domain, currentScore + (matches * dk.weight));
        }
    });
    
    // Find domain with highest score
    let maxScore = 0;
    let bestDomain: DatasetDomain = "unknown" as DatasetDomain;
    
    scores.forEach((score, domain) => {
        if (score > maxScore) {
            maxScore = score;
            bestDomain = domain;
        }
    });
    
    // If no strong match, check task type for hints
    if (maxScore === 0 && task) {
        const taskLower = task.toLowerCase();
        if (taskLower.includes("image") || taskLower.includes("vision") || taskLower.includes("detection")) {
            return "computer-vision";
        }
        if (taskLower.includes("text") || taskLower.includes("language") || taskLower.includes("nlp")) {
            return "nlp";
        }
    }
    
    // Require minimum score threshold to avoid false positives
    if (maxScore < 5) {
        return "general";
    }
    
    // Special handling: medicine and healthcare are related
    if (bestDomain === "medicine" || bestDomain === "healthcare") {
        const medicineScore = scores.get("medicine") || 0;
        const healthcareScore = scores.get("healthcare") || 0;
        if (medicineScore > healthcareScore * 1.5) {
            return "medicine" as DatasetDomain;
        } else if (healthcareScore > medicineScore * 1.5) {
            return "healthcare" as DatasetDomain;
        } else {
            // If both are high, prefer medicine for medical-specific terms
            return (medicineScore >= healthcareScore ? "medicine" : "healthcare") as DatasetDomain;
        }
    }
    
    return bestDomain;
}

export function getDomainDisplayName(domain: DatasetDomain): string {
    const names: Record<DatasetDomain, string> = {
        "medicine": "Medicine",
        "healthcare": "Healthcare",
        "security": "Security",
        "finance": "Finance",
        "education": "Education",
        "science": "Science",
        "technology": "Technology",
        "social": "Social",
        "legal": "Legal",
        "business": "Business",
        "multimedia": "Multimedia",
        "nlp": "Natural Language Processing",
        "computer-vision": "Computer Vision",
        "general": "General",
        "unknown": "Unknown"
    };
    return names[domain] || "Unknown";
}

