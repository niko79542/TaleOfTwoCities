### Search Function

searches based on 1536 valid embeddings.

otherwise falls back to keyword search.

### Retrieval Rocketship emoji

 Retrieval script combines pgvector cosine ranking and Postgres full-text search (tsv) using reciprocal rank fusion scoped by an optional JSON metadata filter.



 
 
 
 ### Bounded Agent Runtime & SSE Streaming (max_rounds = 3)

 The model is allows 3 rounds to fetch context for our queries.

 Verify that chunks fetched form Postgres are in the allowed ID's retrieved by the model.

 And that it did not hallucinate an ID that it THINKS should have been fetched.


 The POST /chat endpoint streams valid SSE and catches invented citations.