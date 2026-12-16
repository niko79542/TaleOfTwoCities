
 
 ### Bounded Agent Runtime & SSE Streaming (max_rounds = 3)

 The model is allows 3 rounds to fetch context for our queries.

 Verify that chunks fetched form Postgres are in the allowed ID's retrieved by the model.

 And that it did not hallucinate an ID that it THINKS should have been fetched.


 The POST /chat endpoint streams valid SSE and catches invented citations.