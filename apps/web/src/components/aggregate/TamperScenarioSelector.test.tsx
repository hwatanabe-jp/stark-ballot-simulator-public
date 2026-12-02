import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@stark-ballot/web/hooks';
import { buildLanguageCookie } from '@stark-ballot/web/i18n/language';
import { KnowledgeItem } from '../knowledge/KnowledgeItem';
import { TamperScenarioSelector } from './TamperScenarioSelector';

describe('TamperScenarioSelector', () => {
  it('retains every supported scenario without exposing internal identifiers', () => {
    const onChange = vi.fn();
    render(<TamperScenarioSelector value={null} onChange={onChange} />, { wrapper: LanguageProvider });
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual(['S0', 'S1', 'S2', 'S3', 'S4', 'S5']);
    for (const radio of radios) expect(radio).not.toBeChecked();
    for (const scenario of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'])
      expect(screen.queryByText(scenario)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('scenario-radio-S5'));
    expect(onChange).toHaveBeenCalledWith('S5');
  });

  it('preserves the selected scenario and blocks selection while finalization is active', () => {
    const onChange = vi.fn();
    render(<TamperScenarioSelector value="S4" onChange={onChange} disabled />, { wrapper: LanguageProvider });
    expect(within(screen.getByTestId('scenario-radio-S4')).getByRole('radio')).toBeChecked();
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    fireEvent.click(screen.getByTestId('scenario-radio-S0'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'Exclude One Random Vote', 'Exclude one randomly selected vote from the tally.'],
    ['ja', 'ランダムに選んだ1票を除外する', 'ランダムに選んだ1票を集計から除外します'],
  ] as const)(
    'describes the same single random exclusion in the selector and knowledge panel (%s)',
    (language, label, description) => {
      document.cookie = buildLanguageCookie(language);
      render(
        <>
          <TamperScenarioSelector value="S5" onChange={vi.fn()} />
          <dl>
            <KnowledgeItem
              item={{ key: 'scenarioId', value: 'S5', isNew: false, addedAt: 0 }}
              label="Scenario"
              language={language}
            />
          </dl>
        </>,
        { wrapper: LanguageProvider },
      );
      const radio = within(screen.getByTestId('scenario-radio-S5')).getByRole('radio');
      expect.soft(radio).toHaveAccessibleName(label);
      expect.soft(radio).toHaveAccessibleDescription(description);
      expect(screen.getByRole('definition')).toHaveTextContent(label);
    },
  );
});
