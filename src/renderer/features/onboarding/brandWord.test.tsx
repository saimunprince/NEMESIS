import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setAssistantName } from '../../i18n/name';
import { Onboarding } from './Onboarding';
import { SignInScreen } from '../signin/SignInScreen';

// UI-02: the big brand word on the first-run setup and the sign-in screen was the literal "JARVIS".

const word = () => document.querySelector('.nx-onb-word')?.textContent;

describe('the brand word follows the assistant name', () => {
  afterEach(() => {
    cleanup();
    setAssistantName('Jarvis');
  });

  it('first-run setup', () => {
    setAssistantName('Nova');
    render(<Onboarding ipc={createIpcClient(fakeBridge({ 'load-user-profile': {} }).bridge)} rerun={false} onDone={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(word()).toBe('NOVA');
  });

  it('sign-in screen', () => {
    setAssistantName('Nova');
    render(<SignInScreen ipc={createIpcClient(fakeBridge().bridge)} mode="signin" onSignedIn={vi.fn()} onLocalOnly={vi.fn()} />);
    expect(word()).toBe('NOVA');
  });

  it('the factory name stays JARVIS', () => {
    render(<SignInScreen ipc={createIpcClient(fakeBridge().bridge)} mode="not-configured" onSignedIn={vi.fn()} onLocalOnly={vi.fn()} />);
    expect(word()).toBe('JARVIS');
  });
});
