We can't submit files with our github link so I decided to do my diagram in a markdown file.

Flow of data is chat.html --> Hono --> Ollama (Model gemma3:270m since thats what we requested) --> chat.html
Messages that are put into chat.html are also stored temporarily in the history array which I would put a cool arrow pointing to it in a diagram.