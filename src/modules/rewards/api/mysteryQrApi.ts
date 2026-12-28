import { supabase } from '@/infrastructure/supabase/client';

export interface MysteryQrResult {
  won: boolean;
  prize?: string | null;
}

export interface MysteryPrize {
  id: string;
  prize: string;
  instructions: string;
  fulfilled_at: string | null;
}

export async function getMysteryQrResult(scanId: string): Promise<MysteryQrResult | null> {
  const { data, error } = await supabase.rpc('get_mystery_qr_result', { p_scan: scanId });
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw error;
  return data as MysteryQrResult | null;
}

export async function getMysteryClues(campaignId: string): Promise<string[]> {
  const { data, error } = await supabase.rpc('get_mystery_qr_clues', { p_campaign: campaignId });
  if (error) throw error;
  return (data ?? []) as string[];
}

export async function getMysteryPrizes(campaignId: string): Promise<MysteryPrize[]> {
  const { data, error } = await supabase.rpc('get_my_mystery_prizes', { p_campaign: campaignId });
  if (error?.code === 'PGRST202' || error?.code === '42883') return [];
  if (error) throw error;
  return (data ?? []) as MysteryPrize[];
}
