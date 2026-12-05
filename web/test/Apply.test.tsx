import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Apply } from '../src/pages/Apply.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fillForm(prefs: [string, string, string]) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Full name'), 'Asha Verma');
  await user.type(screen.getByLabelText('Date of birth (YYYY-MM-DD)'), '2002-03-14');
  await user.selectOptions(screen.getByLabelText('First choice district'), prefs[0]);
  await user.selectOptions(screen.getByLabelText('Second choice district'), prefs[1]);
  await user.selectOptions(screen.getByLabelText('Third choice district'), prefs[2]);
  return user;
}

afterEach(cleanup);

describe('Apply', () => {
  it('submits the application and shows the application number to sign in with', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(201, { applicantId: 'A0000042' }));
    render(<Apply onCancel={() => {}} />);
    const user = await fillForm(['D04', 'D01', 'D17']);
    await user.click(screen.getByLabelText('I need a ground-floor seat'));
    await user.click(screen.getByRole('button', { name: 'Submit application' }));

    expect(await screen.findByText('A0000042')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/registration/applicants');
    expect(JSON.parse(String(init!.body))).toEqual({
      name: 'Asha Verma',
      dob: '2002-03-14',
      districtPrefs: ['D04', 'D01', 'D17'],
      needsGroundFloor: true,
      needsScribe: false,
    });
  });

  it('does not offer a district already chosen in another choice', async () => {
    render(<Apply onCancel={() => {}} />);
    await fillForm(['D05', 'D09', 'D17']);
    const offered = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options, (o) => o.value);

    expect(offered('First choice district')).toContain('D05');
    expect(offered('First choice district')).not.toContain('D09');
    expect(offered('First choice district')).not.toContain('D17');
    expect(offered('Second choice district')).not.toContain('D05');
    expect(offered('Third choice district')).not.toContain('D05');
    expect(offered('Third choice district')).not.toContain('D09');
    expect(offered('Third choice district')).toHaveLength(28);
  });

  it('turns on a ground-floor seat when a scribe is needed', async () => {
    render(<Apply onCancel={() => {}} />);
    const user = await fillForm(['D01', 'D02', 'D03']);
    await user.click(screen.getByLabelText('I need a scribe'));

    expect((screen.getByLabelText('I need a ground-floor seat') as HTMLInputElement).checked).toBe(true);
  });

  it('shows a plain message when the server refuses the application', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(400, { error: 'invalid_request', issues: [] }));
    render(<Apply onCancel={() => {}} />);
    const user = await fillForm(['D01', 'D02', 'D03']);
    await user.click(screen.getByRole('button', { name: 'Submit application' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Check the details');
  });
});
