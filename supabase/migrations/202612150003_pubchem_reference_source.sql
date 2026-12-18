BEGIN;

INSERT INTO public.data_sources (code, name, source_type, base_url)
VALUES (
  'pubchem',
  'NCBI PubChem',
  'public_api',
  'https://pubchem.ncbi.nlm.nih.gov/'
)
ON CONFLICT (code) DO NOTHING;

COMMIT;
