import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Sparkline, TrendChart } from './Charts';
import { LevelLegend, LevelPill, ResidentDot } from './Level';

describe('Charts components', () => {
  it('Sparkline renders empty svg when fewer than 2 values, and polyline/polygon otherwise', () => {
    const { container, rerender } = render(<Sparkline values={[72]} width={60} height={20} />);
    expect(container.querySelector('svg')).toHaveAttribute('width', '60');
    expect(container.querySelector('polyline')).toBeNull();

    rerender(<Sparkline values={[70, 70, 70]} alert={false} />);
    const poly = container.querySelector('polyline');
    expect(poly).not.toBeNull();
    expect(poly).toHaveAttribute('stroke', 'var(--norm)');
    expect(poly?.getAttribute('points')).not.toContain('NaN');

    rerender(<Sparkline values={[68, 95, 115]} alert />);
    expect(container.querySelector('polyline')).toHaveAttribute('stroke', 'var(--high)');
    expect(container.querySelector('polygon')).not.toBeNull();
  });

  it('TrendChart renders baseline band when range provided and handles empty values', () => {
    const { container, rerender } = render(
      <TrendChart values={[65, 72, 110]} range={{ min: 60, max: 80 }} domain={[40, 130]} color="var(--high)" />,
    );
    expect(container.querySelector('rect')).not.toBeNull();
    expect(container.querySelector('polyline')).toHaveAttribute('stroke', 'var(--high)');
    expect(container.querySelector('circle')).not.toBeNull();

    rerender(<TrendChart values={[]} domain={[0, 1]} />);
    expect(container.querySelector('rect')).toBeNull();
    expect(container.querySelector('circle')).toBeNull();
  });
});

describe('Level components', () => {
  it('LevelPill renders default Bulgarian text and supports custom text override', () => {
    const { rerender } = render(<LevelPill level="high" />);
    expect(screen.getByText('ВИСОКО')).toHaveClass('pill', 'high');

    rerender(<LevelPill level="medium" text="СРЕДНО · Удар" className="tag" />);
    expect(screen.getByText('СРЕДНО · Удар')).toHaveClass('pill', 'medium', 'tag');
  });

  it('ResidentDot pairs color with accessible text label as both Link and span', () => {
    const { rerender } = render(
      <MemoryRouter>
        <ResidentDot level="high" label="И.П." to="/alerts/A-0412" />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'И.П. – ВИСОКО' });
    expect(link).toHaveAttribute('href', '/alerts/A-0412');
    expect(link).toHaveTextContent('И.П.');

    rerender(<ResidentDot level="norm" label="В.В." size="sm" />);
    const img = screen.getByRole('img', { name: 'В.В. – НОРМА' });
    expect(img).toBeEmptyDOMElement();

    rerender(<ResidentDot level="unknown" label="?" title="Неидентифициран човек" />);
    expect(screen.getByRole('img', { name: 'Неидентифициран човек' })).toHaveTextContent('?');
  });

  it('LevelLegend lists all 5 severity levels with descriptions', () => {
    render(<LevelLegend />);
    const list = screen.getByRole('list', { name: 'Легенда на нивата' });
    expect(list.querySelectorAll('li')).toHaveLength(5);
    expect(screen.getByText('НОРМА')).toBeInTheDocument();
    expect(screen.getByText('ВИСОКО')).toBeInTheDocument();
    expect(screen.getByText('ИНФО')).toBeInTheDocument();
  });
});
