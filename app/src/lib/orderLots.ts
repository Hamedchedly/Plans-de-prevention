import { supabase } from './supabase'

/** Lots enregistrés des fiches (table order_lots), par numéro de commande. */
export async function fetchOrderLots(numbers: string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>()
  for (let i = 0; i < numbers.length; i += 300) {
    const { data, error } = await supabase.from('order_lots').select('order_number,lot_code').in('order_number', numbers.slice(i, i + 300))
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as { order_number: string; lot_code: number }[]) {
      out.set(r.order_number, [...(out.get(r.order_number) ?? []), r.lot_code])
    }
  }
  return out
}
