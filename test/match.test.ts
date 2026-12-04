import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normArtist, normTitle, scorePair, stripEdition, titleVariants } from '../server/match/normalize.js';

const rel = (title: string, artist: string) => ({ titles: titleVariants(title), artists: [normArtist(artist)] });
const alb = (title: string, artist: string) => ({ title: normTitle(title), artist: normArtist(artist), rawArtist: artist });
const score = (d: [string, string], r: [string, string]) => scorePair(rel(...d), alb(...r));

test('edition suffixes are stripped', () => {
  assert.equal(stripEdition('Hello Nasty (Deluxe Edition/Remastered)'), 'Hello Nasty');
  assert.equal(stripEdition('Abbey Road (2019 Mix)'), 'Abbey Road');
  assert.equal(stripEdition('Rumours [1977]'), 'Rumours');
  assert.equal(stripEdition('Abbey Road - 2009 Remaster'), 'Abbey Road');
  assert.equal(stripEdition('Enter The Wu-Tang (36 Chambers)'), 'Enter The Wu-Tang (36 Chambers)');
});

test('normalisation: case, accents, leading The, ampersand', () => {
  assert.equal(normArtist('The Beatles'), 'beatles');
  assert.equal(normArtist('Sigur Rós'), 'sigur ros');
  assert.equal(normArtist('Prince & The Revolution'), normArtist('Prince and the Revolution'));
  assert.equal(normArtist('Various'), 'various artists');
});

test('same album links automatically', () => {
  assert.ok(score(['Kind Of Blue', 'Miles Davis'], ['Kind of Blue', 'Miles Davis']) >= 0.9);
  assert.ok(score(['Hello Nasty', 'Beastie Boys'], ['Hello Nasty (Deluxe Edition/Remastered)', 'Beastie Boys']) >= 0.9);
  assert.ok(score(['Enter The Wu-Tang (36 Chambers)', 'Wu-Tang Clan'], ['Enter the Wu‐Tang (36 Chambers)', 'Wu‐Tang Clan / Unknown Artist']) >= 0.9);
  assert.ok(score(['Alfredo II', 'Freddie Gibbs & The Alchemist'], ['Alfredo 2', 'Freddie Gibbs & the Alchemist']) >= 0.9);
});

test('different albums do not link or queue', () => {
  assert.ok(score(['Led Zeppelin II', 'Led Zeppelin'], ['Led Zeppelin IV', 'Led Zeppelin']) < 0.75);
  assert.ok(score(['Gimme Fiction', 'Spoon'], ['Gimme Fiction (Home Demos)', 'Spoon']) < 0.75);
  assert.ok(score(['Star Wars', 'John Williams'], ['Star Wars: Episode IV - A New Hope [Original Motion Picture Soundtrack]', 'John Williams']) < 0.75);
  assert.ok(score(['Hounds Of Love', 'Kate Bush'], ['Love', 'The Beatles']) < 0.75);
  assert.ok(score(['The Blueprint', 'Jay-Z'], ['The Blueprint 3', 'Jay-Z']) < 0.75);
});

test('Japanese dual titles try each part', () => {
  assert.ok(score(['Ride On Time = ライド・オン・タイム', 'Tatsuro Yamashita'], ['Ride On Time', 'Tatsuro Yamashita']) >= 0.9);
  assert.ok(score(['Ride On Time = ライド・オン・タイム', 'Tatsuro Yamashita'], ['ライド・オン・タイム', 'Tatsuro Yamashita']) >= 0.9);
});

test('same title, artist in another script goes to review', () => {
  const s = score(['For You', '山下達郎'], ['For You', 'Tatsuro Yamashita']);
  assert.ok(s >= 0.75 && s < 0.9, String(s));
});
