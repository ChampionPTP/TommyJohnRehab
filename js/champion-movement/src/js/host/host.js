// What the host app (Champion Tommy John) hands the test runner.
export const host = {
  athlete: null,
  assessment: null,
  onSave: null,   // (assessment) => void, on every save of the result
  onExit: null,   // (reason: 'done' | 'cancel', path) => void
};
