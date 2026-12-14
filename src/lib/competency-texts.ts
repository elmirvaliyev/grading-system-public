// Texts of the participant plan and the rater proposal (competency assessment, G2): English keys translated with t(),
// shared by the server pages and the client components.

export const BLOCK_TEXT: Record<string, string> = {
  NOT_FOUND: 'Not found or outside your access', NO_ASSIGNMENT: 'No primary assignment on the reference date', MULTIPLE_PRIMARY: 'More than one primary assignment on the reference date — correct the assignments first',
  ASSIGNMENT_NOT_IN_FORCE: 'The chosen assignment is not this employee’s or not in force on the reference date', POSITION_NOT_IN_FORCE: 'The position was abolished before the reference date',
  NO_PROFILE: 'The position has no competency profile in force on the reference date', EMPTY_PROFILE: 'The profile in force has no competency',
  MIXED_SCALES: 'The profile uses more than one scale or scale version; no rule for combining them is approved, so it is not assessed', MISSING_WEIGHTS: 'The model weights competencies, but the profile has competencies without a weight',
  ALREADY_IN_PERIOD: 'Already a participant of this period with this assignment', DUPLICATE_PICK: 'Chosen twice',
};
export const WARNING_TEXT: Record<string, string> = {
  NEW_HIRE: 'Hired after the period started', LEAVING: 'Leaves (termination date) by the end of the period', EMPLOYEE_INACTIVE: 'The employee record is inactive',
  POSITION_INACTIVE_NOW: 'The position is inactive now (it was in force on the reference date)', ADDITIONAL_ASSIGNMENT: 'Additional assignment — assessed separately',
};
export const RATER_BLOCK_TEXT: Record<string, string> = {
  NO_REPORTS_TO: 'No rater proposed: the position has no “reports to” position', MANAGER_VACANT: 'No rater proposed: nobody holds the manager position {detail} on the reference date',
  MANY_MANAGERS: 'No rater proposed: several people hold the manager position ({detail})', SELF: 'No rater proposed: the employee would rate themselves',
  MANAGER_NO_ACCOUNT: 'No rater proposed: the manager {detail} has no user account (none is created)', MANAGER_ACCOUNT_INACTIVE: 'No rater proposed: the account of the manager {detail} is inactive',
};

/** Why two results are not compared (G3, competency-compare.ts), and what changed between them. */
export const NOT_COMPARABLE_TEXT: Record<import('@/core/competency-compare').NotComparable, string> = {
  SCALE_VERSION: 'different scale versions', WEIGHTING: 'weighting switched on/off', COMPETENCIES: 'different competencies', WEIGHTS: 'different weights',
};
export const CHANGE_TEXT: Record<import('@/core/competency-compare').Change, string> = {
  POSITION_RECORD: 'position name/PCODE as recorded', PROFILE: 'profile version', MODEL: 'model version', SCALE: 'scale version', WEIGHTS: 'weights', RATER: 'rater',
};
