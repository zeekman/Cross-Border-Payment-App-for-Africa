export function stepReducer(state, action) {
  switch (action.type) {
    case 'NEXT': return { step: Math.min(state.step + 1, 4) };
    case 'BACK': return { step: Math.max(state.step - 1, 1) };
    case 'GO': return { step: action.step };
    case 'RESET': return { step: 1 };
    default: return state;
  }
}
