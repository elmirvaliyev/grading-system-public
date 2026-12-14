/** Badge colour of an audit action. */
export const actionTone = (a: string): 'red' | 'green' | 'blue' | 'slate' =>
  a === 'DELETE' || a === 'FAILED_LOGIN' || a.endsWith('DEACTIVATE') ? 'red'
    : a === 'CREATE' || a.startsWith('IMPORT') || a === 'USER_PROVISION' || a === 'MODEL_CREATE' ? 'green'
      : a.startsWith('MODEL_') || a === 'ACTIVATE' || a.endsWith('_CHANGE') ? 'blue' : 'slate';
