insert into titles (title_id, title_name, bgg, is_symmetric)
values ('iron-bottom-sound', '海战基础', null, 0)
on conflict(title_id) do update set title_name = excluded.title_name;
