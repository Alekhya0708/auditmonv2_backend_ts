// Helpers
export {
  randomDate,
  getNestedValue,
  generateId,
  customJsonStringify,
} from "./helpers";

// Data compatibility utilities
export {
  extractSubmissionData,
  getSubmissionTimestamp,
  getTxId,
  getCaseId,
  getPrimaryId,
  getCompanyName,
  getNaicsCode,
  getNaicsDescription,
  getBrokerName,
  getAnnualRevenue,
  getEmployeeCount,
  getLatestSubmissionByCaseId,
  getAllLatestSubmissions,
  getAllLatestSubmissionsCompatible,
  safeGetSubmissionField,
  verifyCollectionCompatibility,
  logCollectionUsage,
} from "./dataCompatibility";
