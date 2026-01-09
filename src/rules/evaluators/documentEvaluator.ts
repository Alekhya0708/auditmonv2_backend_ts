import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

interface RequiredDocument {
  name: string;
  types: string[];
}

interface SubmissionDocument {
  type?: string;
  name?: string;
  // allow extra fields without breaking
  [key: string]: unknown;
}

export class DocumentEvaluator {
  private readonly category = "Document Completeness";
  private readonly checkIdPrefix = "DOC-";
  private readonly requiredDocuments: RequiredDocument[];

  constructor() {
    // Same business rules as Python version
    this.requiredDocuments = [
      {
        name: "Application Form",
        types: ["application"],
      },
      {
        name: "Loss Runs",
        types: ["loss", "claim", "history"],
      },
      {
        name: "Financial Statements",
        types: ["financial", "balance sheet", "income statement"],
      },
    ];
  }

  public evaluate(submission: Record<string, any>): ComplianceCheck {
    const documents: SubmissionDocument[] = Array.isArray(submission.documents)
      ? submission.documents
      : [];

    // No documents at all -> hard non-compliant
    if (!documents.length) {
      return {
        checkId: `${this.checkIdPrefix}${generateId()}`,
        category: this.category,
        status: "non-compliant",
        findings: "No documents provided with submission",
        timestamp: new Date(),
        dataPoints: {
          requiredDocuments: this.requiredDocuments.map((d) => d.name).join(", "),
          providedDocuments: "None",
        },
      };
    }

    const missingDocuments: string[] = [];
    const providedDocuments: string[] = [];

    for (const required of this.requiredDocuments) {
      let found = false;

      for (const doc of documents) {
        const docType = (doc.type ?? "").toString().toLowerCase();
        const docName = (doc.name ?? "").toString().toLowerCase();

        // Match if any of the required types appears in type or name
        if (
          required.types.some((t) => {
            const token = t.toLowerCase();
            return docType.includes(token) || docName.includes(token);
          })
        ) {
          found = true;
          providedDocuments.push(doc.name ?? "Unknown");
          break;
        }
      }

      if (!found) {
        missingDocuments.push(required.name);
      }
    }

    // Determine status and findings
    if (missingDocuments.length > 0) {
      const status =
        missingDocuments.length > 1 ? "non-compliant" : "at-risk";

      const findings = `Missing required documents: ${missingDocuments.join(
        ", "
      )}`;

      return {
        checkId: `${this.checkIdPrefix}${generateId()}`,
        category: this.category,
        status,
        findings,
        timestamp: new Date(),
        dataPoints: {
          requiredDocuments: this.requiredDocuments.map((d) => d.name).join(", "),
          providedDocuments: providedDocuments.join(", "),
          missingDocuments: missingDocuments.join(", "),
        },
      };
    }

    // All required docs present
    return {
      checkId: `${this.checkIdPrefix}${generateId()}`,
      category: this.category,
      status: "compliant",
      findings: "All required documents provided",
      timestamp: new Date(),
      dataPoints: {
        requiredDocuments: this.requiredDocuments.map((d) => d.name).join(", "),
        providedDocuments: providedDocuments.join(", "),
      },
    };
  }
}
