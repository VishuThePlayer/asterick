/** Turns what pageXTimeline read from an X status page into text for read_article: the post, then its first replies. */
type XPostLite = {
  id: string; handle: string; author: string; created_at: string | null; text: string;
  replies: number | null; reposts: number | null; likes: number | null; bookmarks: number | null; views: number | null;
  media_type: string; images: string[]; video_duration?: string | null; quoted_handle?: string | null; quoted_text?: string | null;
  verified?: boolean | null; replied_to_handle?: string | null;
};

export const statusIdOf = (url: string) => /^https:\/\/(www\.)?(x|twitter)\.com\/[^/?#]+\/status\/(\d+)/.exec(url)?.[3] ?? null;

const counts = (post: XPostLite) => (['replies', 'reposts', 'likes', 'bookmarks', 'views'] as const)
  .filter(name => post[name] !== null).map(name => `${post[name]!.toLocaleString('en-US')} ${name}`).join(', ');

export function formatXPost(posts: XPostLite[], statusId: string, maxReplies = 5): string {
  const main = posts.find(post => post.id === statusId);
  if (!main) return '';
  const lines = [
    `Post by ${main.author || main.handle} (@${main.handle})${main.verified ? ' [verified]' : ''}${main.created_at ? `, ${main.created_at}` : ''}`,
    `URL: https://x.com/${main.handle}/status/${main.id}`,
    '', main.text || '(no text)', '',
  ];
  if (main.media_type !== 'none') lines.push(`Media: ${main.media_type}${main.video_duration ? `, ${main.video_duration} long` : ''}${main.images.length ? `, pictures: ${main.images.join(' ')}` : ''}`);
  if (main.quoted_handle) lines.push(`Quotes @${main.quoted_handle}: ${main.quoted_text ?? ''}`.trim());
  const stats = counts(main);
  if (stats) lines.push(`Counts: ${stats}`);
  const replies = posts.filter(post => post.id !== main.id && BigInt(post.id) > BigInt(main.id)).slice(0, maxReplies);
  if (replies.length) {
    lines.push('', `First ${replies.length} replies:`);
    for (const reply of replies) lines.push(`- @${reply.handle}${reply.created_at ? ` (${reply.created_at})` : ''}: ${reply.text.replace(/\s+/g, ' ')}${reply.likes ? ` [${reply.likes} likes]` : ''}`);
  }
  return lines.join('\n');
}
