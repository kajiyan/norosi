import React from 'react';
import { render, screen } from '@testing-library/react';
import { BarCenterButton } from '../Bar';

describe('BarCenterButton', () => {
  it.each([
    [false, true], // temporary signal: white disc with the dashed SVG ring
    [true, false], // NFT: filled disc, no dashed ring
  ])('onChain=%s → dashed ring %s', (onChain, dashed) => {
    render(<BarCenterButton onChain={onChain} label="Light" onClick={() => {}} />);
    const button = screen.getByRole('button', { name: 'Light' });
    expect(button.querySelector('circle[stroke-dasharray]') !== null).toBe(dashed);
  });
});
