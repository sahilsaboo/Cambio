-- All writes in this file must run as service_role (normally from the room server).

select public.start_tracked_match(
  'match_demo_001',
  'room_MINT-FOX',
  3,
  '[{"display_name":"Sahil","seat":0},{"display_name":"Mia","seat":1}]'::jsonb
);

select public.record_completed_game(
  'game_demo_001',
  'room_MINT-FOX',
  'match_demo_001',
  1,
  'Sahil',
  '[
    {"display_name":"Sahil","seat":0,"score":4,"card_count":2,"winner":true,"called_cambio":true},
    {"display_name":"Mia","seat":1,"score":8,"card_count":3,"winner":false,"called_cambio":false}
  ]'::jsonb,
  now()
);

select public.change_match_best_of('match_demo_001', 1, 5, 'Sahil');
select public.offer_match_extension('match_demo_001', 2, 7);
select public.vote_match_extension('match_demo_001', 2, 'Sahil', true);
select public.vote_match_extension('match_demo_001', 2, 'Mia', true);
select public.complete_tracked_match('match_demo_001', 'Sahil');

-- Safe aggregate read; this is the only operation available to browser clients.
select * from public.get_rivalry_summary('sahil');
