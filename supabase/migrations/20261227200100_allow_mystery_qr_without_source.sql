-- Legacy databases require a source for every QR. Mystery drops deliberately
-- detach the placeholder source so the hidden QR is not linked to a map pin.
ALTER TABLE public.qr_codes ALTER COLUMN interaction_source_id DROP NOT NULL;
