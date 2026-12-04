import { expect } from '@playwright/test';

export const STAFF = { reception: 'sara@example.test', coach: 'faisal@example.test' };

export async function signIn(page, email) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(process.env.SEED_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
}

export const menu = (page, name) => page.getByRole('navigation').getByRole('link', { name, exact: true });
