import { defineConfig } from 'vite';

const matchFeed = /^\/match-feed\/([a-z0-9.]{3,32})\/([0-9]{1,20})$/;

export default defineConfig({
  server: {
    proxy: {
      [matchFeed.source]: {
        target: 'https://site.api.espn.com',
        changeOrigin: true,
        rewrite: path => path.replace(matchFeed, '/apis/site/v2/sports/soccer/$1/summary?event=$2'),
      },
    },
  },
});
