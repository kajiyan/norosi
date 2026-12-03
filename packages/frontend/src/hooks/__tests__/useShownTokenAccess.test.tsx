import React from 'react';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createTestStore } from '@/test-utils/createTestStore';
import { useShownTokenAccess } from '../useShownTokenAccess';

const a = { id: 'a' };
const b = { id: 'b' };

function setup(initial: { shown: { id: string }[]; isMoving: boolean }) {
  const store = createTestStore();
  const dispatch = jest.spyOn(store, 'dispatch');
  const hook = renderHook(
    ({ shown, isMoving }: { shown: { id: string }[]; isMoving: boolean }) =>
      useShownTokenAccess(shown, isMoving),
    {
      initialProps: initial,
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    },
  );
  const marks = () =>
    dispatch.mock.calls.map(([action]) => (action as unknown as { payload: string[] }).payload);
  return { ...hook, marks };
}

describe('useShownTokenAccess', () => {
  it('marks nothing mid-move, even as tokens come and go, then marks what is shown once it stops', () => {
    const shown = [a];
    const { rerender, marks } = setup({ shown, isMoving: true });
    rerender({ shown: [a, b], isMoving: true });
    rerender({ shown: [b], isMoving: true });
    expect(marks()).toEqual([]);

    rerender({ shown: [b], isMoving: false });
    expect(marks()).toEqual([['b']]);
  });

  it('re-marks the same tokens after a move that kept them all on screen', () => {
    const shown = [a, b];
    const { rerender, marks } = setup({ shown, isMoving: false });
    rerender({ shown, isMoving: true });
    rerender({ shown, isMoving: false });
    expect(marks()).toEqual([
      ['a', 'b'],
      ['a', 'b'],
    ]);
  });

  it('marks tokens that appear while the map is still (data arriving)', () => {
    const { rerender, marks } = setup({ shown: [a], isMoving: false });
    rerender({ shown: [a, b], isMoving: false });
    expect(marks()).toEqual([['a'], ['a', 'b']]);
  });
});
