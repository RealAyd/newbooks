'use server';
import { act, type Said } from '@/server/act';
import { letGo } from '@/server/core';

export async function letItGo(f: FormData): Promise<Said> { return act(f, async (c, v) => { await letGo(c, v.id()); return 'Taken off your list. The record stays as it is.'; }); }
